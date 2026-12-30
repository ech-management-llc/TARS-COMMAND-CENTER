'use strict';
/* Quinn files the FILE too: the "File goes in" picker, the link form, and Quinn's drop box finishing link drafts.
   Plain node, no dependencies. Run:  node tests/w8_02_quinn_filing.test.js   (exit code 1 on failure)
   Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const NAV = read('layers/document-navigator/artifact/navigator.js'), QUINN = read('shared/quinn.js'), AP = read('shared/fl-approvals.js');

let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log('  FAIL: ' + m); } }
function eq(a, b, m) { ok(JSON.stringify(a) === JSON.stringify(b), m + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
const settle = async () => { for (let i = 0; i < 25; i++) await new Promise((r) => setImmediate(r)); };
const text = (el) => el.textContent.replace(/\s+/g, ' ');

const PROPS = [{ id: 'p1', address: '12 Example Lane' }, { id: 'p2', address: '<img src=x> 34 Sample Rd' }];
function admin(over, fileAs) {
  return Object.assign({ id: 'q1', tool: 'propose_admin_record', employee_key: 'quinn', status: 'pending',
    args: { kind: 'loan', label: 'Sample Bank loan', entity_code: null, details: { lender: 'Sample Bank' } },
    confidence: { overall: 0.9 }, proposed_diff: fileAs === undefined ? {} : { file_as: fileAs }, created_at: '2026-12-01T08:00:00Z' }, over || {});
}
function link(over, fileAs) {
  return Object.assign({ id: 'l1', tool: 'propose_document_link', employee_key: 'quinn', status: 'needs_input',
    args: { document_id: 'd1', target_type: 'property', target_id: null, target_descriptor: 'Example Lane' },
    confidence: { overall: 0.8, problems: { target: 'no single accessible match' } },
    proposed_diff: fileAs === undefined ? {} : { file_as: fileAs }, created_at: '2026-12-01T09:00:00Z' }, over || {});
}
function bill(fileAs) {
  return { id: 'i1', tool: 'propose_intake_payable', employee_key: 'quinn', status: 'needs_input', args: { item: 'Pipe repair', amount: 90 },
    confidence: {}, proposed_diff: { area_lead: 'margo', file_as: fileAs }, created_at: '2026-12-01T10:00:00Z' };
}

function makeWin(o) {
  const doc = createDocument('<div id="q"></div><div id="ap"></div>');
  const calls = [], posts = [], folders = [];
  const win = { document: doc, console, setTimeout, clearTimeout, setImmediate, Promise, URL, Object, Array, String, Number, Date, JSON, Math, RegExp,
    isNaN, isFinite, encodeURIComponent, decodeURIComponent, Error, location: { origin: 'https://board.test' }, confirm: () => true, addEventListener() {} };
  win.window = win; win.self = win;
  win.parent = { postMessage(m) { posts.push(m); } };
  const S = { rows: o.rows, answer: o.answer || {}, vocab: o.vocab };
  win.flApi = { authed: () => true, callX: (m, p, b) => {
    calls.push({ m, p, b });
    const good = (d) => Promise.resolve({ ok: true, status: 200, data: d });
    if (p === '/api/ai/employees') return good([{ id: 'e', key: 'quinn', hired: true }]);
    if (p === '/api/ai/pending') return good(S.rows);
    if (p === '/api/calendar/pending') return good([]);
    if (p === '/api/properties' && m === 'POST') return o.refuse ? Promise.resolve({ ok: false, status: 403, data: null }) : good({ id: 'p9', address: b.address });
    if (p === '/api/properties') return good(o.props || PROPS);
    if (p === '/api/entities') return good([{ id: 'uuid-not-used', code: 'RVG', name: 'Rivergate LLC' }]);
    if (p === '/api/documents/vocabulary' && S.vocab) return good(S.vocab);
    if (/\/(affirm|approve|reject)$/.test(p)) return good(S.answer);
    return Promise.resolve({ ok: false, status: 404, data: null });
  } };
  const call = (m, p, b) => win.flApi.callX(m, p, b);
  win.flQuinn = { employees: () => call('GET', '/api/ai/employees'), pending: () => call('GET', '/api/ai/pending'),
    affirm: (id, b) => call('POST', '/api/ai/pending/' + id + '/affirm', b), approve: (id, b) => call('POST', '/api/ai/pending/' + id + '/approve', b),
    reject: (id) => call('POST', '/api/ai/pending/' + id + '/reject', {}) };
  vm.createContext(win);
  if (o.nav !== false) vm.runInContext(NAV, win);
  vm.runInContext(QUINN, win);
  if (o.approvals !== false) vm.runInContext(AP, win);
  return { win, doc, calls, posts, folders, S, q: doc.getElementById('q'), ap: doc.getElementById('ap'),
    lastPost: () => calls.filter((c) => c.m === 'POST').pop() };
}
async function box(o) {
  const t = makeWin(o);
  t.win.FLQuinn.mount(t.q, { onOpenFolder: (f) => t.folders.push(f) }); await settle();
  return t;
}
const pick = (el, v) => { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); };

(async () => {
  console.log('1. an older server: no folder line, the same calls');
  {
    const t = await box({ rows: [admin()] });
    ok(t.q.querySelector('[data-qfile]') === null && !/File goes in/.test(text(t.q)), 'no folder line');
    ok(!t.calls.some((c) => c.p === '/api/documents/vocabulary'), 'the folder list is not read');
    t.q.querySelector('[data-qact="approve"]').click(); await settle();
    eq(Object.keys(t.lastPost().b), ['edits', 'acks'], 'approve sends what it sent before');
    ok(/Filed/.test(text(t.q)) && t.q.querySelector('[data-qfiled]') === null, 'and says nothing about the file');
  }

  console.log('2. Quinn\'s card: the picker');
  {
    let t = await box({ rows: [admin(null, 'loan_document')], answer: { record: { kind: 'loan' }, filed_document: { document_id: 'd1', kind: 'loan_document', folder: 'loans-lenders' } } });
    let s = t.q.querySelector('[data-qfile]');
    eq(s.value, 'loan_document', 'the suggested folder is picked');
    ok(/Loans and lenders: Loan document/.test(text(s)), 'in the navigator\'s own words');
    const vals = Array.from(s.querySelectorAll('option')).map((x) => x.getAttribute('value'));
    ok(!vals.some((v) => t.win.FLDocNav.tierOf(v) === 'sensitive') && vals.indexOf('closing_statement') >= 0, 'protected types are not offered, closing statements are');
    t.q.querySelector('[data-qact="approve"]').click(); await settle();
    ok(!('file_as' in t.lastPost().b), 'an unchanged folder is not sent');
    ok(/File moved to Loans and lenders\./.test(text(t.q)), 'the answer says where the file went');
    t.q.querySelector('[data-qfolder]').click();
    eq(t.folders, ['loans-lenders'], 'and the button opens that folder');

    t = await box({ rows: [admin(null, 'loan_document')], answer: { filed_document: null } });
    pick(t.q.querySelector('[data-qfile]'), 'deed');
    t.q.querySelector('[data-qact="approve"]').click(); await settle();
    eq(t.lastPost().b.file_as, 'deed', 'a changed folder is sent');
    ok(/the file itself stayed where it was/.test(text(t.q)), 'a file that did not move is said honestly');

    t = await box({ rows: [admin({ status: 'needs_input' }, 'insurance_policy')] });
    s = t.q.querySelector('[data-qfile]');
    eq(s.value, 'insurance_policy', 'a type the list has no name for is still shown');
    ok(/Insurance policies: Insurance policy/.test(text(s)), 'under its own folder');
    pick(s, 'closing_statement');
    t.q.querySelector('[data-qact="affirm"]').click(); await settle();
    eq([t.lastPost().p, t.lastPost().b.file_as], ['/api/ai/pending/q1/affirm', 'closing_statement'], 'confirm sends it too');

    t = await box({ rows: [admin(null, null)] });
    eq(t.q.querySelector('[data-qfile]').value, '', 'no suggestion: the file is left where it is unless a folder is picked');
    t = await box({ rows: [admin(null, '"><img src=x>')] });
    ok(t.q.querySelectorAll('img').length === 0, 'a bad value is never drawn as markup');
    t = await box({ rows: [admin(null, 'deed')], nav: false });
    ok(/File goes in Deed/.test(text(t.q)) && !t.q.querySelector('[data-qfile]'), 'without the folder list the name shows, with no picker');
  }

  console.log('3. the account\'s own folder names arrive late and keep a pick');
  {
    const t = makeWin({ rows: [], vocab: null });
    const v = t.win.FLDocNav.fallbackVocab(); v.folders[2].label = 'Deeds <b>and</b> land';
    t.S.vocab = v; t.S.rows = [admin(null, 'deed')];
    t.win.FLQuinn.mount(t.q, {}); await settle();
    const s = t.q.querySelector('[data-qfile]');
    ok(/Deeds <b>and<\/b> land: Deed/.test(text(s)) && s.querySelectorAll('b').length === 0, 'the server\'s words, as text');
  }

  console.log('4. protected files');
  {
    for (const row of [admin({ status: 'needs_input', args: { kind: 'vendor', label: 'x', details: { _redacted: 'y' } } }, 'invoice'), admin(null, 'tax_return')]) {
      const t = await box({ rows: [row] });
      ok(/Sensitive Documents/.test(text(t.q.querySelector('[data-qfilenote]'))) && !t.q.querySelector('[data-qfile]'), 'says Sensitive Documents and offers no folder');
    }
    const t = await box({ rows: [link({ confidence: { source_sensitive: 'tax_return', sensitive_link_blocked: true, problems: {} } }, 'closing')] });
    ok(!t.q.querySelector('[data-aplinkrec]') && /Open Sensitive Documents/.test(text(t.q)), 'a protected link offers no record picker, only the protected screen');
  }

  console.log('5. a bill form and its folder');
  {
    const t = await box({ rows: [bill('invoice')] });
    pick(t.q.querySelector('[data-qintake] [data-qfile]'), 'receipt');
    t.q.querySelector('[data-qintake] [data-qact="affirm"]').click(); await settle();
    eq(t.lastPost().b, { edits: {}, file_as: 'receipt' }, 'confirm sends the folder beside the edits');
  }

  console.log('6. a closing paper is finished in Quinn\'s own box');
  {
    const t = await box({ rows: [link(null, 'closing_statement')], answer: {} });
    const card = () => t.q.querySelector('[data-apcard]');
    ok(card() !== null && !/No open proposals|other draft/.test(text(t.q)), 'the link draft is drawn here, not only counted');
    const rec = () => t.q.querySelector('[data-aplinkrec]');
    ok(/12 Example Lane/.test(text(rec())) && rec().querySelectorAll('img').length === 0, 'the properties are offered, as text');
    t.q.querySelector('[data-apact="linkto"]').click(); await settle();
    ok(!t.lastPost() && /Pick what this file belongs to first/.test(text(t.q)), 'nothing is sent before a record is picked');
    pick(t.q.querySelector('[data-aplinktype]'), 'entity'); await settle();
    eq(Array.from(rec().querySelectorAll('option')).map((x) => x.getAttribute('value')), ['', 'RVG'], 'a company goes by its code');
    pick(t.q.querySelector('[data-aplinktype]'), 'property'); await settle();
    pick(rec(), 'p1');
    t.S.rows = [link({ status: 'pending', args: { target_type: 'property', target_id: 'p1', target_descriptor: 'Example Lane' } }, 'closing_statement')];
    t.q.querySelector('[data-apact="linkto"]').click(); await settle();
    eq([t.lastPost().p, t.lastPost().b], ['/api/ai/pending/l1/affirm', { target_type: 'property', target_id: 'p1' }], 'confirm names the picked record');
    pick(t.q.querySelector('[data-qfile]'), 'deed');
    t.S.answer = { link: {}, filed_document: { document_id: 'd1', kind: 'deed', folder: 'deeds' } };
    t.S.rows = [];
    t.q.querySelector('[data-apact="approve"]').click(); await settle();
    eq(t.lastPost().b, { edits: null, acks: [], file_as: 'deed' }, 'approve sends the changed folder');
    ok(/File moved to Deeds and titles\./.test(text(t.q)) && !card(), 'and says where the file went');
    t.q.querySelector('[data-apfolder]').click();
    eq(t.folders, ['deeds'], 'its button opens the folder on this page');

    const old = await box({ rows: [link()], approvals: false });
    ok(/1 other draft waits on the Employees screen/.test(text(old.q)), 'without the approval cards it is counted as before');
  }

  console.log('7. the Employees screen');
  {
    const t = makeWin({ rows: [link({ status: 'pending' }, 'closing'), admin(null, 'loan')], answer: { filed_document: { kind: 'closing', folder: 'contracts' } } });
    t.win.flApprovals.mount(t.ap, {}); await settle();
    eq(t.ap.querySelectorAll('[data-qfile]').length, 2, 'both cards carry the folder picker');
    t.ap.querySelector('[data-apact="approve"]').click(); await settle();
    t.ap.querySelector('[data-apfolder]').click();
    eq(t.posts.pop(), { type: 'tcc:open-layer', layer: 'document-navigator' }, 'Open the folder opens Document Navigator');
  }

  console.log('7b. the first papers of a new account: the property is added from the card');
  {
    const where = (id, addr) => link({ id, args: { document_id: 'd' + id, target_type: 'property', target_id: null, target_descriptor: addr } }, 'deed');
    const props = (t) => t.calls.filter((c) => c.m === 'POST' && c.p === '/api/properties');
    const cards = (t) => Array.from(t.q.querySelectorAll('[data-aplink]'));
    let t = await box({ rows: [where('l1', '7128 Alder Avenue, Danbury Falls, TX'), where('l2', '7128 ALDER AVENUE Danbury Falls TX'), where('l3', '9 Other Road')], props: [] });
    ok(/None on file yet/.test(text(cards(t)[0])) && props(t).length === 0, 'an empty account: nothing to pick, and nothing is added on its own');
    eq(cards(t)[0].querySelector('[data-apnewaddr]').getAttribute('value'), '7128 Alder Avenue, Danbury Falls, TX', 'the address Quinn read is filled in');
    cards(t)[0].querySelector('[data-apaddprop]').click(); await settle();
    eq(props(t).map((c) => c.b), [{ address: '7128 Alder Avenue, Danbury Falls, TX' }], 'one property is added');
    eq(cards(t).map((c) => c.querySelector('[data-aplinkrec]').value), ['p9', 'p9', ''], 'picked here and on the other paper about it, not on a different address');
    ok(!t.lastPost() || !/affirm|approve/.test(t.lastPost().p), 'nothing is confirmed for the person');
    cards(t)[1].querySelector('[data-apaddprop]').click(); await settle();
    ok(props(t).length === 1 && /already on your list/.test(text(t.q)), 'the same address is never added twice');
    t = await box({ rows: [where('l1', '1 Nowhere St')], props: [], refuse: true });
    cards(t)[0].querySelector('[data-apaddprop]').click(); await settle();
    ok(/may not add properties/.test(text(t.q)) && /None on file yet/.test(text(cards(t)[0])), 'a refusal is said');
    pick(cards(t)[0].querySelector('[data-aplinktype]'), 'entity'); await settle();
    ok(cards(t)[0].querySelector('[data-apnewprop]').hidden, 'only offered for a property');
  }

  console.log('8. the words on the drop box, and the pages load what they need');
  {
    const t = await box({ rows: [] });
    const w = text(t.q.querySelector('#q_drop'));
    ok(/PDFs, photos, scans, Word, Excel and plain text files/.test(w) && /Nothing is filed until you approve it/.test(w) && /ask TARS about it/.test(w), w);
    const order = (p, list) => { const h = read(p); const at = list.map((x) => h.indexOf(x)); return at.every((n, i) => n > 0 && (!i || n > at[i - 1])); };
    ok(order('layers/document-navigator/artifact/index.html', ['src="navigator.js"', 'shared/quinn.js?v=', 'shared/fl-approvals.js?v=', 'FLQuinn.mount(']), 'Document Navigator');
    ok(order('layers/employees/artifact/index.html', ['document-navigator/artifact/navigator.js"', 'shared/quinn.js?v=', 'shared/fl-approvals.js?v=']), 'Employees');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
