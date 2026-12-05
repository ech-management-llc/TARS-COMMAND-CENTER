#!/usr/bin/env node
'use strict';
/* W2-35 — the four admin record tiles can be corrected and show their documents.
   Plain node, no dependencies, made-up data only (the Rivergate set). Run:
       node tests/records_tile.test.js      (exit code 1 on failure)

     1. The pages: all four load fl-access.js and fl-linked-docs.js (files that exist, same cache-bust token);
        Loans has the property dropdown; Vendors has the COI expiry date under the key FL's calendar reads.
     2. Edit sends ONLY what changed; an emptied box is null (removes that field); nothing changed sends nothing.
     3. The digit guards run on the edit form: letters, a pasted full number and a short entry are refused in the
        browser and nothing is sent. A prefilled box starts accepted.
     4. A full number already on file is never put on the screen; the edit form opens that box empty with a
        sentence, and saving it blank (or ticking Remove on an extra key) sends null.
     5. FL's 422 is shown next to the box it is about ("already on file" in its own words); 403, 404 and no
        answer each get their own words, and the card and the list stay as they were.
     6. A saved edit redraws the card from the server's answer. Untouched odd values (a rate kept as text, a select
        value outside the page's choices) are never sent.
     7. Keys the form does not know are shown under "Also on file", humanized, never hidden.
     8. Each card mounts the documents strip for admin_record:<id>; past twelve cards a button does it; without the
        strip file the card says where documents live.
     9. TD-257: an empty list says "you can't see" when that is the truth, with the frozen no-access wording.
    10. Loans: properties fill the dropdown; create and edit send property_id (null clears).
    11. Every value reaching the edit form is escaped (all five characters). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Element, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }
const text = (el) => (el ? el.textContent : '');
const click = (el) => el.dispatchEvent(new Event('click', { bubbles: true }));

const RAW = [];
const inner = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
Object.defineProperty(Element.prototype, 'innerHTML', {
  configurable: true,
  get() { return inner.get.call(this); },
  set(v) { RAW.push(String(v)); inner.set.call(this, v); },
});

const TILE_SRC = read('shared/fl-records-tile.js');
const LABELS_SRC = read('shared/fl-labels.js');
const PAGES = ['personal-information', 'accounts-banking', 'loans-lenders', 'vendors-professionals'];
const pageHtml = (id) => read('layers/' + id + '/artifact/index.html');

/* opts: records, entities, properties (null = unreadable), patch (fn(id, body) -> answer), access (fact or
   'none-file' for no flAccess), strip (false = no flLinkedDocs on the page) */
function world(opts) {
  opts = opts || {};
  const doc = createDocument('<div class="art-wrap"><div id="rec-root"></div></div>');
  const sent = [], strips = [];
  const win = { document: doc, console, setTimeout, clearTimeout, confirm: () => true, addEventListener() {} };
  win.window = win;
  win.flApi = {
    authed: () => !opts.signedOut, authExpired: () => false,
    callX: (method, p, body) => {
      sent.push({ op: method, path: p, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
      const id = decodeURIComponent(p.replace('/api/admin-records/', ''));
      const ans = opts.patch ? opts.patch(id, body) : null;
      return Promise.resolve(ans || { ok: false, status: 0, data: null });
    },
  };
  win.flRecords = {
    listX: (kind) => {
      sent.push({ op: 'list', kind });
      return Promise.resolve({ ok: true, status: 200, data: JSON.parse(JSON.stringify(opts.records || [])) });
    },
    create: (payload) => {
      sent.push({ op: 'create', payload: JSON.parse(JSON.stringify(payload)) });
      return Promise.resolve(Object.assign({ id: 'new-1' }, payload));
    },
    del: () => Promise.resolve({}),
  };
  win.flEntities = { list: () => Promise.resolve(opts.entities || []) };
  win.flProperties = { list: () => Promise.resolve(opts.properties === undefined ? [] : opts.properties) };
  if (opts.strip !== false) {
    win.flLinkedDocs = { mountStrip: (el, o) => { strips.push(o); el.textContent = 'strip:' + o.target; return { reload() {} }; } };
  }
  if (opts.access) {
    win.flAccess = { read: () => (opts.access === 'reject' ? Promise.reject(new Error('x')) : Promise.resolve(opts.access)) };
  }
  const ctx = vm.createContext(win);
  const run = (src, name) => vm.runInContext(src, ctx, { filename: name });
  return { doc, win, sent, strips, run, $: (id) => doc.getElementById(id) };
}
function mountTile(cfg, opts) {
  const W = world(opts);
  W.run(LABELS_SRC, 'fl-labels.js');
  W.run(TILE_SRC, 'fl-records-tile.js');
  W.win.FLRecordsTile.mount(cfg);
  return W;
}
// run a real page's own mount script (unwrapped from its try/catch, so a crash fails the test)
function runPage(id, opts) {
  const W = world(opts);
  W.run(LABELS_SRC, 'fl-labels.js');
  W.run(TILE_SRC, 'fl-records-tile.js');
  const m = pageHtml(id).match(/<script>\s*try\s*\{([\s\S]*?FLRecordsTile\.mount\([\s\S]*?)\}\s*catch\s*\(e\)\s*\{\s*\}\s*<\/script>/);
  ok(!!m, id + ': found the page mount script');
  if (m) W.run(m[1], id + ' (mount)');
  return W;
}
const patches = (W) => W.sent.filter((s) => s.op === 'PATCH');
const card = (W, id) => Array.from(W.doc.querySelectorAll('#rec-list .rec-card')).filter((c) => c.getAttribute('data-rec') === id)[0];
const box = (W, key) => W.doc.querySelector('#rec-edit [data-k="' + key + '"]');
const fmsg = (W, key) => text(W.$('rec-efm-' + key));
async function openEdit(W, id) { click(card(W, id).querySelector('.rec-edit-btn')); await settle(); }
async function saveEdit(W) { click(W.doc.querySelector('#rec-edit .rec-esave')); await settle(); }

const BANK = {
  kind: 'bank_account', title: 'Accounts', icon: 'A', labelLabel: 'Account nickname', entityLink: true, retentionDefault: '7yr',
  fields: [
    { key: 'institution', label: 'Institution', type: 'text' },
    { key: 'type', label: 'Type', type: 'select', options: ['Checking', 'Savings', 'Credit card', 'Line of credit'] },
    { key: 'last4', label: 'Last 4', type: 'text', digits: 4, why: 'the full account number does not belong here' },
    { key: 'opened', label: 'Opened', type: 'date' },
  ],
};
const LOAN = {
  kind: 'loan', title: 'Loans & Lenders', labelLabel: 'Loan / lender name', entityLink: true, propertyLink: true, retentionDefault: '7yr',
  fields: [
    { key: 'lender', label: 'Lender', type: 'text' },
    { key: 'current_balance', label: 'Current balance ($)', type: 'number' },
    { key: 'rate', label: 'Rate (%)', type: 'number', suffix: '%' },
    { key: 'payment', label: 'Payment ($/mo)', type: 'number' },
    { key: 'maturity', label: 'Maturity', type: 'date' },
  ],
};
const bankRec = (over) => Object.assign({
  id: 'b1', kind: 'bank_account', label: 'Rivergate operating', entity_code: 'RVG', retention: '7yr',
  details: { institution: 'Rivergate Community Bank', type: 'Checking', last4: '1234' }, notes: 'main account',
}, over || {});
const ENTS = [{ code: 'RVG', name: 'Rivergate Holdings' }, { code: 'RVX', name: 'Rivergate Two' }];

(async function main() {
  /* ── 1 ── */
  section('1. the four pages');
  PAGES.forEach((id) => {
    const html = pageHtml(id);
    const tags = Array.from(html.matchAll(/<script src="\.\.\/\.\.\/\.\.\/shared\/([\w.-]+\.js)(\?v=[^"]*)?"><\/script>/g)).map((m) => ({ file: m[1], token: m[2] || '' }));
    const files = tags.map((t) => t.file);
    ['fl-access.js', 'fl-linked-docs.js'].forEach((f) => {
      eq(files.filter((x) => x === f).length, 1, id + ': loads ' + f + ' once');
      ok(fs.existsSync(path.join(ROOT, 'shared', f)), id + ': ' + f + ' exists');
      ok(files.indexOf(f) > files.indexOf('fl-api.js') && files.indexOf(f) < files.indexOf('fl-records-tile.js'), id + ': ' + f + ' loads after fl-api.js and before the tile');
    });
    eq(Array.from(new Set(tags.map((t) => t.token))).length, 1, id + ': one cache-bust token on every shared script');
  });
  ok(/propertyLink:\s*true/.test(pageHtml('loans-lenders')), 'loans: the page asks for the property dropdown');
  ok(/key:\s*'coi_expires',\s*label:\s*'[^']+',\s*type:\s*'date'/.test(pageHtml('vendors-professionals')), 'vendors: a COI expiry date under the key coi_expires');
  {
    const W = runPage('vendors-professionals', { records: [] });
    await settle();
    const b = W.doc.querySelector('#rec-form [data-k="coi_expires"]');
    ok(!!b && b.getAttribute('type') === 'date', 'vendors: the add form has a date box for the COI expiry');
    W.$('rec-label').value = 'Rivergate Plumbing';
    b.value = '2027-03-31';
    click(W.$('rec-save'));
    await settle();
    const c = W.sent.filter((s) => s.op === 'create')[0];
    eq(c && c.payload.details, { coi_expires: '2027-03-31' }, 'vendors: the COI expiry is sent as the date typed');
  }
  {
    const W = runPage('loans-lenders', { records: [], properties: [{ id: 'p1', address: '12 Rivergate Ln' }] });
    await settle();
    ok(!!W.$('rec-property'), 'loans: the real page shows the property dropdown');
  }

  /* ── 2 ── */
  section('2. edit sends only what changed');
  {
    const W = mountTile(BANK, { records: [bankRec()], entities: ENTS, patch: (id, body) => ({ ok: true, status: 200, data: Object.assign(bankRec(), { details: { institution: 'Rivergate Credit Union', last4: '1234' } }) }) });
    await settle();
    await openEdit(W, 'b1');
    ok(!!W.$('rec-edit'), 'Edit opens the form in the card');
    eq(W.$('rec-elabel').value, 'Rivergate operating', 'the name is prefilled');
    eq(box(W, 'institution').value, 'Rivergate Community Bank', 'a text field is prefilled');
    eq(box(W, 'type').value, 'Checking', 'a select is prefilled');
    eq(box(W, 'last4').value, '1234', 'the digit box is prefilled');
    eq(W.$('rec-eentity').value, 'RVG', 'the company is prefilled');
    eq(W.$('rec-enotes').value, 'main account', 'the notes are prefilled');
    await saveEdit(W);
    eq(patches(W).length, 0, 'nothing changed: nothing is sent');
    ok(/Nothing changed/.test(text(W.$('rec-emsg'))), 'and it says so');
    box(W, 'institution').value = 'Rivergate Credit Union';
    box(W, 'type').value = '';
    await saveEdit(W);
    const p = patches(W);
    eq(p.length, 1, 'one PATCH');
    eq(p[0] && p[0].path, '/api/admin-records/b1', 'to the record');
    eq(p[0] && p[0].body, { details: { institution: 'Rivergate Credit Union', type: null } }, 'only the changed field, and null for the emptied one');
    ok(!W.$('rec-edit'), 'the form closes on a save');
    ok(/Saved changes/.test(text(card(W, 'b1'))), 'the card says it saved');
    ok(text(card(W, 'b1')).indexOf('Rivergate Credit Union') >= 0 && text(card(W, 'b1')).indexOf('Checking') < 0, 'the card is redrawn from the server answer');
  }
  {
    const W = mountTile(BANK, { records: [bankRec()], entities: ENTS, patch: () => ({ ok: true, status: 200, data: bankRec() }) });
    await settle();
    await openEdit(W, 'b1');
    W.$('rec-elabel').value = '  Rivergate payroll ';
    W.$('rec-eentity').value = '';
    W.$('rec-enotes').value = '';
    await saveEdit(W);
    eq(patches(W)[0] && patches(W)[0].body, { label: 'Rivergate payroll', entity_code: null, notes: null }, 'name trimmed; company and notes cleared with null');
  }
  {
    const W = mountTile(BANK, { records: [bankRec()], patch: () => ({ ok: true, status: 200, data: bankRec() }) });
    await settle();
    await openEdit(W, 'b1');
    W.$('rec-elabel').value = '   ';
    await saveEdit(W);
    eq(patches(W).length, 0, 'a blank name is refused in the browser');
    ok(/name\/label is required/.test(text(W.$('rec-emsg'))), 'and says why');
  }

  /* ── 3 ── */
  section('3. the digit guards on the edit form');
  {
    const W = mountTile(BANK, { records: [bankRec()] });
    await settle();
    await openEdit(W, 'b1');
    const b = box(W, 'last4');
    eq(b.getAttribute('inputmode'), 'numeric', 'the edit digit box asks for the number keyboard');
    eq(b.getAttribute('aria-describedby'), 'rec-efm-last4', 'and points at its own message line');
    eq(b.getAttribute('data-ok'), '1234', 'a prefilled box starts accepted');
    const ev = new Event('beforeinput', { cancelable: true, inputType: 'insertText', data: 'x' });
    b.dispatchEvent(ev);
    ok(ev.defaultPrevented, 'a typed letter is refused');
    ok(/digits only/.test(fmsg(W, 'last4')), 'with a sentence under the box');
    b.value = '123456789';
    b.dispatchEvent(new Event('input', {}));
    eq(b.value, '1234', 'a full number that lands anyway is put back to the last accepted value');
    ok(/None of it was kept|extra digit was not kept/.test(fmsg(W, 'last4')), 'and the sentence says it was not kept');
    b.value = '12';
    b.setAttribute('data-ok', '12');
    await saveEdit(W);
    eq(patches(W).length, 0, 'a short entry blocks the save: nothing is sent');
    ok(/Nothing was saved/.test(text(W.$('rec-emsg'))) && /needs exactly 4 digits/.test(fmsg(W, 'last4')), 'and says what is short');
    // the add form keeps its own guards and messages
    ok(!!W.doc.querySelector('#rec-form [data-k="last4"]') && !!W.$('rec-fm-last4'), 'the add form still has its own digit box and line');
  }

  /* ── 4 ── */
  section('4. a full number already on file');
  {
    const rec = bankRec({ details: { institution: 'Rivergate Community Bank', last4: '123456789', account_number: '0001234567' } });
    const W = mountTile(BANK, { records: [rec], patch: () => ({ ok: true, status: 200, data: bankRec() }) });
    await settle();
    const t = text(card(W, 'b1'));
    ok(t.indexOf('123456789') < 0 && t.indexOf('0001234567') < 0, 'the card never shows a full number');
    ok(t.indexOf('•••• 6789') >= 0 && t.indexOf('•••• 4567') >= 0, 'it shows the last four, saying a longer number is on file');
    ok(/ALSO ON FILE/.test(t) && t.indexOf('Account number') >= 0, 'an extra key is shown, humanized');
    await openEdit(W, 'b1');
    eq(box(W, 'last4').value, '', 'the edit box opens empty');
    ok(/holds 9 digits/.test(fmsg(W, 'last4')) && /leave the box blank to remove it/.test(fmsg(W, 'last4')), 'with a sentence saying why and what blank does');
    ok(text(W.$('rec-edit')).indexOf('123456789') < 0 && text(W.$('rec-edit')).indexOf('0001234567') < 0, 'the edit form never shows a full number');
    const x = W.doc.querySelector('#rec-edit .rec-xdel');
    eq(x && x.getAttribute('data-x'), 'account_number', 'the extra key can be removed');
    x.checked = true;
    await saveEdit(W);
    eq(patches(W)[0] && patches(W)[0].body, { details: { last4: null, account_number: null } }, 'blank and Remove both send null');
  }

  /* ── 5 ── */
  section('5. the server\'s refusals');
  {
    const loan = { id: 'l1', kind: 'loan', label: 'Rivergate first mortgage', details: { lender: 'Rivergate Credit Union', payment: 'about 1200', maturity: '2031-06-01', maturity_date: 'June 1, 2031' } };
    const detail = "invalid details for kind 'loan' — maturity: maturity must be a date (YYYY-MM-DD); payment: already on file: monthly payment must be a number, 0 or more; maturity_date: already on file: odd; lender_ref: must match x";
    const W = mountTile(LOAN, { records: [loan], properties: [], patch: () => ({ ok: false, status: 422, data: { detail } }) });
    await settle();
    await openEdit(W, 'l1');
    box(W, 'maturity').value = '06/01/2031';
    await saveEdit(W);
    eq(patches(W)[0] && patches(W)[0].body, { details: { maturity: '06/01/2031' } }, 'the untouched odd payment is not sent');
    ok(/Maturity/.test(fmsg(W, 'maturity')) && /must be a date \(YYYY-MM-DD\)/.test(fmsg(W, 'maturity')), 'the problem shows under the maturity box');
    ok(/already on file is not accepted any more/.test(fmsg(W, 'payment')) && /monthly payment must be a number/.test(fmsg(W, 'payment')), '"already on file" gets its own words under its box');
    const xm = W.doc.querySelector('#rec-edit .rec-xmsg[data-x="maturity_date"]');
    ok(/Remove from this record/.test(text(xm)), 'a problem on an extra key shows beside it, with how to clear it');
    ok(/Nothing was changed/.test(text(W.$('rec-emsg'))) && /Lender ref/.test(text(W.$('rec-emsg'))), 'a problem on a key nowhere on the form goes to the general line');
    ok(!!W.$('rec-edit'), 'the form stays open with what was typed');
    eq(box(W, 'maturity').value, '06/01/2031', 'the typed value is still there');
  }
  for (const c of [
    { status: 403, data: { detail: "only the record's creator or an admin can edit it" }, re: /Only the person who added this record, or an admin, can change it/ },
    { status: 403, data: { detail: 'entity move not allowed' }, re: /not allowed to make that change \(entity move not allowed\)/ },
    { status: 404, data: { detail: 'record not found' }, re: /no longer on file for you/ },
    { status: 404, data: { detail: 'property not found' }, re: /property you picked is no longer available to you/ },
    { status: 403, data: { detail: 'requires edit access to this property (view is read-only)' }, re: /You can view that property but not attach records to it/ },
    { status: 0, data: null, re: /didn’t answer/ },
    { status: 503, data: { detail: 'This feature needs a database update that has not been applied yet.' }, re: /database update/ },
    { status: 500, data: { detail: 'x' }, re: /error \(500\)/ },
    { status: 422, data: { detail: [{ loc: ['body', 'property_id'], msg: 'Input should be a valid UUID' }] }, re: /Property id: Input should be a valid UUID/ },
  ]) {
    const W = mountTile(BANK, { records: [bankRec()], patch: () => ({ ok: false, status: c.status, data: c.data }) });
    await settle();
    await openEdit(W, 'b1');
    box(W, 'institution').value = 'Rivergate Savings';
    await saveEdit(W);
    const m = text(W.$('rec-emsg'));
    ok(c.re.test(m), c.status + ': the words fit the answer (got ' + JSON.stringify(m) + ')');
    ok(/Nothing was changed/.test(m), c.status + ': it says nothing changed');
    click(W.doc.querySelector('#rec-edit .rec-ecancel'));
    await settle();
    ok(text(card(W, 'b1')).indexOf('Rivergate Community Bank') >= 0 && text(card(W, 'b1')).indexOf('Rivergate Savings') < 0, c.status + ': Cancel shows the record as it was');
  }

  /* ── 6 ── */
  section('6. untouched odd values are never sent; one card at a time');
  {
    const loan = { id: 'l2', kind: 'loan', label: 'Rivergate line', details: { lender: 'Rivergate CU', rate: 'Prime + 1.5%', current_balance: 0 } };
    const W = mountTile(LOAN, { records: [loan, { id: 'l3', kind: 'loan', label: 'Rivergate second', details: {} }], properties: [], patch: (id, body) => ({ ok: true, status: 200, data: Object.assign({}, loan, { label: body.label || loan.label }) }) });
    await settle();
    await openEdit(W, 'l2');
    eq(box(W, 'rate').value, 'Prime + 1.5%', 'a rate kept as text opens as it is');
    eq(box(W, 'current_balance').value, '0', 'a real zero opens as 0');
    await openEdit(W, 'l3');
    eq(W.doc.querySelectorAll('#rec-edit').length, 1, 'opening a second card closes the first');
    ok(card(W, 'l3').querySelector('#rec-edit') && !card(W, 'l2').querySelector('#rec-edit'), 'the open form is on the card asked for');
    await openEdit(W, 'l2');
    W.$('rec-elabel').value = 'Rivergate line of credit';
    box(W, 'current_balance').value = '0';
    await saveEdit(W);
    eq(patches(W)[0] && patches(W)[0].body, { label: 'Rivergate line of credit' }, 'the text rate and the unchanged zero are not sent');
  }
  {
    const W = mountTile(BANK, { records: [bankRec({ details: { type: 'checking (old form)' } })] });
    await settle();
    ok(text(card(W, 'b1')).indexOf('checking (old form)') >= 0, 'a stored select value outside the choices shows on the card');
    await openEdit(W, 'b1');
    eq(box(W, 'type').value, 'checking (old form)', 'and the edit form keeps it selected, marked as on file');
    await saveEdit(W);
    eq(patches(W).length, 0, 'so an untouched edit sends nothing');
  }

  /* ── 7 ── */
  section('7. keys the form does not know');
  {
    const W = mountTile(LOAN, { records: [{ id: 'l4', kind: 'loan', label: 'AI-filed loan', details: { lender: 'Rivergate CU', principal: 250000, maturity_date: 'June 1, 2031', terms: { io: true } } }], properties: [] });
    await settle();
    const t = text(card(W, 'l4'));
    ['Principal', '250000', 'Maturity date', 'June 1, 2031', 'Terms', '{"io":true}'].forEach((s) => ok(t.indexOf(s) >= 0, 'the card shows ' + s));
  }

  /* ── 8 ── */
  section('8. the documents strip on each card');
  {
    const W = mountTile(BANK, { records: [bankRec(), bankRec({ id: 'b2', entity_code: null })] });
    await settle();
    eq(W.strips.map((s) => s.target), ['admin_record:b1', 'admin_record:b2'], 'one strip per card, for that record');
    // S-1: a bank account is gated by the financials clearance, a plain document under its company would not be
    eq(W.strips[0].entity_code, undefined, 'a gated kind (bank account) files its uploads under no company, even when the record has one');
    eq(W.strips[1].entity_code, undefined, 'and under none when the record has none');
    ok(W.strips.every((s) => s.canUpload === true && /attached to this record/.test(s.emptyText)), 'the strip can upload and has plain empty words');
    ok(text(card(W, 'b1')).indexOf('managed in Document Navigator') < 0, 'the old static documents line is gone');
    await openEdit(W, 'b1');
    click(W.doc.querySelector('#rec-edit .rec-ecancel'));
    await settle();
    eq(W.strips.length, 3, 'closing the edit form remounts that card\'s strip');
  }
  {
    const W = mountTile(LOAN, { records: [{ id: 'l9', kind: 'loan', label: 'Rivergate note', entity_code: 'RVG', details: {} }], properties: [] });
    await settle();
    eq(W.strips[0] && W.strips[0].entity_code, undefined, 'a loan (gated) files its uploads under no company');
    const PI = { kind: 'personal_info', title: 'Personal Information', fields: [{ key: 'phone', label: 'Phone', type: 'text' }] };
    const P = mountTile(PI, { records: [{ id: 'pi1', kind: 'personal_info', label: 'Pat Rivergate', entity_code: 'RVG', details: {} }] });
    await settle();
    eq(P.strips[0] && P.strips[0].entity_code, undefined, 'personal information (gated) files its uploads under no company');
    const VEN = { kind: 'vendor', title: 'Vendors', entityLink: true, fields: [{ key: 'trade', label: 'Trade', type: 'text' }] };
    const V = mountTile(VEN, { records: [{ id: 'v1', kind: 'vendor', label: 'Rivergate Plumbing', entity_code: 'RVG', details: {} }] });
    await settle();
    eq(V.strips[0] && V.strips[0].entity_code, 'RVG', 'a vendor (no gate) still files its uploads under the record\'s company');
  }
  {
    const many = Array.from({ length: 14 }, (_, i) => bankRec({ id: 'm' + i }));
    const W = mountTile(BANK, { records: many });
    await settle();
    eq(W.strips.length, 12, 'twelve strips load at once');
    const more = card(W, 'm13').querySelector('.rec-docs-show');
    ok(!!more, 'past twelve, a card offers "Show documents"');
    click(more);
    await settle();
    eq(W.strips[W.strips.length - 1].target, 'admin_record:m13', 'clicking it mounts that card\'s strip');
  }
  {
    const W = mountTile(BANK, { records: [bankRec()], strip: false });
    await settle();
    ok(/kept in Administration → Document Navigator/.test(text(card(W, 'b1'))), 'without the strip file the card says where documents live');
  }

  /* ── 9 ── */
  section('9. TD-257: empty states');
  const FROZEN = "You don't have access to any companies yet. Ask the owner of this account to give you access.";
  {
    const W = mountTile(BANK, { records: [], access: { kind: 'none', why: 'refused' } });
    await settle();
    const t = text(W.$('rec-list'));
    ok(t.indexOf(FROZEN) >= 0, 'a person given no company is told so, in the frozen words');
    ok(!/records yet\. Add one above/.test(t), 'and is not told nothing exists');
    ok(!!W.$('rec-form'), 'the add form is still there (records she adds herself are hers)');
  }
  for (const k of ['empty', 'has']) {
    const W = mountTile(BANK, { records: [], access: { kind: k } });
    await settle();
    ok(/No accounts records yet\. Add one above/.test(text(W.$('rec-list'))), k + ': the plain empty words');
  }
  for (const a of [{ kind: 'unknown', why: 'slow' }, 'reject']) {
    const W = mountTile(BANK, { records: [], access: a });
    await settle();
    const t = text(W.$('rec-list'));
    ok(/records you can see yet/.test(t) && !/Add one above/.test(t), (a.kind || a) + ': an unread fact claims nothing');
  }
  {
    const W = mountTile(BANK, { records: [] });
    await settle();
    ok(/No accounts records yet/.test(text(W.$('rec-list'))), 'without fl-access.js on the page, the words are as before');
  }
  {
    // the fact arrives after a record was saved: the late answer must not overwrite the list
    let release;
    const W = mountTile(BANK, { records: [] });
    W.win.flAccess = { read: () => new Promise((r) => { release = r; }) };
    await settle();
    W.$('rec-label').value = 'Rivergate new';
    click(W.$('rec-save'));
    await settle();
    if (release) release({ kind: 'none' });
    await settle();
    ok(text(W.$('rec-list')).indexOf('Rivergate new') >= 0 && text(W.$('rec-list')).indexOf(FROZEN) < 0, 'a late access answer does not overwrite a list that now has a record');
  }
  {
    const words = (() => { const W = world(); W.run(TILE_SRC, 't'); return W.win.FLRecordsTile._emptyWords; })();
    ok(words({ title: 'Accounts' }, { kind: 'none' }).indexOf('You don&#39;t have access to any companies yet.') >= 0, 'the frozen sentence is escaped, not altered');
  }

  /* ── 10 ── */
  section('10. loans: the property dropdown');
  {
    const props = [{ id: 'p1', address: '12 Rivergate Ln' }, { id: 'p2', address: '40 Rivergate Ct' }];
    const loan = { id: 'l5', kind: 'loan', label: 'Rivergate note', property_id: 'p1', details: {} };
    const W = mountTile(LOAN, { records: [loan], properties: props, patch: (id, body) => ({ ok: true, status: 200, data: Object.assign({}, loan, body) }) });
    await settle();
    eq(Array.from(W.doc.querySelectorAll('#rec-property option')).map((o) => o.getAttribute('value')), ['', 'p1', 'p2'], 'the add form lists the properties');
    ok(text(card(W, 'l5')).indexOf('12 Rivergate Ln') >= 0, 'the card names the linked property');
    W.$('rec-label').value = 'Rivergate second note';
    W.$('rec-property').value = 'p2';
    click(W.$('rec-save'));
    await settle();
    eq(W.sent.filter((s) => s.op === 'create')[0].payload.property_id, 'p2', 'create sends property_id');
    await openEdit(W, 'l5');
    eq(W.$('rec-eproperty').value, 'p1', 'edit opens on the linked property');
    W.$('rec-eproperty').value = '';
    await saveEdit(W);
    eq(patches(W)[0] && patches(W)[0].body, { property_id: null }, 'emptying it sends null');
    ok(text(card(W, 'l5')).indexOf('12 Rivergate Ln') < 0, 'and the card no longer names it');
  }
  {
    const W = mountTile(LOAN, { records: [{ id: 'l6', kind: 'loan', label: 'x', property_id: 'p9', details: {} }], properties: null });
    await settle();
    ok(/couldn’t be loaded/.test(text(W.$('rec-form'))), 'a property list that could not be read says so');
    eq(W.sent.filter((s) => s.op === 'list').length, 1, 'and the records still load');
    await openEdit(W, 'l6');
    eq(W.$('rec-eproperty').value, 'p9', 'a linked property not in the list stays selected on edit');
    ok(/not in your list/.test(text(W.$('rec-eproperty'))), 'and is named honestly');
  }
  {
    const W = mountTile(BANK, { records: [] });
    await settle();
    ok(!W.$('rec-property'), 'a kind without propertyLink has no property dropdown');
  }

  /* ── 11 ── */
  section('11. escaping on the edit form');
  {
    const H = (t) => t + '\'q"d<img src=x onerror=alert(1)>&z';
    const E = (t) => t + '&#39;q&quot;d&lt;img src=x onerror=alert(1)&gt;&amp;z';
    const rec = { id: H('ID'), label: H('LABEL'), entity_code: H('ENT'), property_id: H('PROP'), notes: H('NOTES'),
      details: { lender: H('LENDER'), [H('XKEY')]: H('XVAL') } };
    const W = mountTile(LOAN, { records: [rec], properties: [{ id: H('PID'), address: H('ADDR') }], entities: [] });
    await settle();
    RAW.length = 0;
    click(W.doc.querySelector('.rec-edit-btn'));
    await settle();
    const raw = RAW.join('\n');
    ['ID', 'LABEL', 'ENT', 'PROP', 'NOTES', 'LENDER', 'XVAL', 'PID', 'ADDR'].forEach((t) => {
      ok(raw.indexOf(E(t)) >= 0, t + ' reaches the edit form escaped');
      ok(raw.indexOf(t + '\'') < 0, t + ' never with a bare apostrophe');
    });
    ok(raw.indexOf('<img') < 0, 'no value became an element');
    eq(W.doc.querySelectorAll('img').length, 0, 'nothing injected');
    eq(W.$('rec-elabel').value, H('LABEL'), 'the name reads back exactly');
    eq(box(W, 'lender').value, H('LENDER'), 'a field reads back exactly');
    eq(W.doc.querySelector('#rec-edit .rec-xdel').getAttribute('data-x'), H('XKEY'), 'an extra key reads back exactly in its attribute');
  }

  /* ── the 422 splitter ── */
  section('12. the 422 splitter');
  {
    const W = world(); W.run(TILE_SRC, 't');
    const sp = W.win.FLRecordsTile._serverProblems;
    eq(JSON.parse(JSON.stringify(sp("invalid details for kind 'vendor' — w9: W-9 must be one of: On file, Requested, Missing; coi_expires: COI expiry must be a date (YYYY-MM-DD)"))),
      { fields: { w9: 'W-9 must be one of: On file, Requested, Missing', coi_expires: 'COI expiry must be a date (YYYY-MM-DD)' }, general: [] }, 'one problem per field key');
    eq(JSON.parse(JSON.stringify(sp('only genesis'))), { fields: {}, general: ['only genesis'] }, 'any other sentence is general');
    eq(JSON.parse(JSON.stringify(sp(null))), { fields: {}, general: [] }, 'no detail is nothing');
  }

  /* ── 13 ── review round 1 ── */
  section('13. C-1: a stored date the date box cannot show is never erased by an edit that did not touch it');
  {
    const loan = { id: 'd1', kind: 'loan', label: 'Old loan', details: { lender: 'Rivergate CU', maturity: '2031-06-01T00:00:00Z' } };
    const W = mountTile(LOAN, { records: [loan], properties: [], patch: (id, body) => ({ ok: true, status: 200, data: Object.assign({}, loan, { label: body.label }) }) });
    await settle();
    await openEdit(W, 'd1');
    eq(box(W, 'maturity').value, '2031-06-01', 'a timestamp opens the date box on its day (a value a browser keeps)');
    W.$('rec-elabel').value = 'Old loan renamed';
    await saveEdit(W);
    eq(patches(W)[0] && patches(W)[0].body, { label: 'Old loan renamed' }, 'a label-only edit sends no maturity');
  }
  {
    const loan = { id: 'd2', kind: 'loan', label: 'Old loan', details: { maturity: '2031-06-01T00:00:00Z' } };
    const W = mountTile(LOAN, { records: [loan], properties: [], patch: () => ({ ok: true, status: 200, data: loan }) });
    await settle();
    await openEdit(W, 'd2');
    box(W, 'maturity').value = '';
    await saveEdit(W);
    eq(patches(W)[0] && patches(W)[0].body, { details: { maturity: null } }, 'emptying a date the box showed still clears it');
  }
  for (const odd of ['06/01/2031', '2031-02-30', 'June 2031']) {
    const loan = { id: 'd3', kind: 'loan', label: 'Old loan', details: { maturity: odd } };
    const W = mountTile(LOAN, { records: [loan], properties: [], patch: (id, body) => ({ ok: true, status: 200, data: Object.assign({}, loan, body.label ? { label: body.label } : {}) }) });
    await settle();
    await openEdit(W, 'd3');
    box(W, 'maturity').value = '';                       // what a browser makes of a value that is not a real YYYY-MM-DD
    ok(fmsg(W, 'maturity').indexOf(odd) >= 0 && /cannot show/.test(fmsg(W, 'maturity')), odd + ': the box says what is on file and that it cannot show it');
    W.$('rec-elabel').value = 'Old loan renamed';
    await saveEdit(W);
    eq(patches(W)[0] && patches(W)[0].body, { label: 'Old loan renamed' }, odd + ': a label-only edit sends no maturity');
  }
  {
    const loan = { id: 'd4', kind: 'loan', label: 'Old loan', details: { maturity: '06/01/2031' } };
    const W = mountTile(LOAN, { records: [loan], properties: [], patch: () => ({ ok: false, status: 0, data: null }) });
    await settle();
    await openEdit(W, 'd4');
    box(W, 'maturity').value = '2031-06-01';
    await saveEdit(W);
    eq(patches(W)[0] && patches(W)[0].body, { details: { maturity: '2031-06-01' } }, 'picking a date replaces the odd one');
    box(W, 'maturity').value = '';
    const x = W.doc.querySelector('#rec-edit .rec-xdel[data-x="maturity"]');
    ok(!!x, 'the hidden date has its own Remove tick');
    x.checked = true;
    await saveEdit(W);
    eq(patches(W)[1] && patches(W)[1].body, { details: { maturity: null } }, 'and only that tick removes it');
  }

  section('14. C-2: a stored value with a line break, untouched, is not sent');
  {
    const PI = { kind: 'personal_info', title: 'Personal Information', fields: [{ key: 'emergency_contact', label: 'Emergency contact', type: 'text' }, { key: 'notes2', label: 'More', type: 'textarea' }] };
    const rec = { id: 'n1', kind: 'personal_info', label: 'A', details: { emergency_contact: 'Pat Doe\n555-0100', notes2: 'line one\nline two' } };
    const W = mountTile(PI, { records: [rec], patch: () => ({ ok: true, status: 200, data: rec }) });
    await settle();
    await openEdit(W, 'n1');
    box(W, 'emergency_contact').value = 'Pat Doe555-0100';   // what a browser's one-line box holds
    W.$('rec-elabel').value = 'B';
    await saveEdit(W);
    eq(patches(W)[0] && patches(W)[0].body, { label: 'B' }, 'only the label is sent');
  }
  {
    const PI = { kind: 'personal_info', title: 'Personal Information', fields: [{ key: 'emergency_contact', label: 'Emergency contact', type: 'text' }] };
    const rec = { id: 'n2', kind: 'personal_info', label: 'A', details: { emergency_contact: 'Pat Doe\n555-0100' } };
    const W = mountTile(PI, { records: [rec], patch: () => ({ ok: true, status: 200, data: rec }) });
    await settle();
    await openEdit(W, 'n2');
    box(W, 'emergency_contact').value = 'Pat Doe 555-0199';
    await saveEdit(W);
    eq(patches(W)[0] && patches(W)[0].body, { details: { emergency_contact: 'Pat Doe 555-0199' } }, 'a real change to it is still sent');
  }

  section('15. C-3: a save that lands after the form closed is kept');
  for (const how of ['cancel', 'other-edit']) {
    let release;
    const saved = Object.assign(bankRec(), { details: { institution: 'Rivergate Credit Union', type: 'Checking', last4: '1234' } });
    const W = mountTile(BANK, { records: [bankRec(), bankRec({ id: 'b2', label: 'Rivergate reserve' })], patch: () => new Promise((r) => { release = r; }) });
    await settle();
    await openEdit(W, 'b1');
    box(W, 'institution').value = 'Rivergate Credit Union';
    await saveEdit(W);
    if (how === 'cancel') click(W.doc.querySelector('#rec-edit .rec-ecancel'));
    else click(card(W, 'b2').querySelector('.rec-edit-btn'));
    await settle();
    release({ ok: true, status: 200, data: saved });
    await settle();
    const t = text(card(W, 'b1'));
    ok(t.indexOf('Rivergate Credit Union') >= 0 && t.indexOf('Rivergate Community Bank') < 0, how + ': the card shows what the server saved');
    ok(/Saved changes/.test(t), how + ': and says it saved');
    if (how === 'other-edit') ok(!!card(W, 'b2').querySelector('#rec-edit'), how + ': the other card\'s form stays open');
    if (how === 'cancel') {
      await openEdit(W, 'b1');
      eq(box(W, 'institution').value, 'Rivergate Credit Union', how + ': the next edit starts from the saved record');
      await saveEdit(W);
      eq(patches(W).length, 1, how + ': so an untouched next edit sends nothing');
    }
  }
  {
    const W = mountTile(BANK, { records: [bankRec()] });
    await settle();
    await openEdit(W, 'b1');
    box(W, 'institution').value = 'Typed but not saved';
    W.$('rec-label').value = 'Rivergate new account';
    click(W.$('rec-save'));
    await settle();
    ok(text(W.$('rec-list')).indexOf('Rivergate new account') >= 0, 'a record added while an edit is open is listed');
    ok(!!card(W, 'b1').querySelector('#rec-edit'), 'and the open edit form stays on its card');
    eq(box(W, 'institution').value, 'Typed but not saved', 'with what was typed');
  }

  section('16. V1-1: Edit again while that card\'s save is on its way');
  for (const outcome of ['saved', 'refused', 'no-answer']) {
    let release, fail;
    const saved = Object.assign(bankRec(), { details: { institution: 'Rivergate Credit Union', type: 'Checking', last4: '1234' } });
    let calls = 0;
    const W = mountTile(BANK, { records: [bankRec()], patch: () => { calls++; return calls === 1 ? new Promise((r, j) => { release = r; fail = j; }) : { ok: true, status: 200, data: saved }; } });
    await settle();
    await openEdit(W, 'b1');
    box(W, 'institution').value = 'Rivergate Credit Union';
    await saveEdit(W);
    click(W.doc.querySelector('#rec-edit .rec-ecancel'));
    await settle();
    ok(/Saving your change/.test(text(card(W, 'b1'))), outcome + ': the closed card says the save is still on its way');
    await openEdit(W, 'b1');
    ok(!card(W, 'b1').querySelector('#rec-edit'), outcome + ': Edit does not open a form from the old values while saving');
    ok(/Edit opens once it has saved/.test(text(card(W, 'b1'))), outcome + ': and says why');
    if (outcome === 'saved') release({ ok: true, status: 200, data: saved });
    else if (outcome === 'refused') release({ ok: false, status: 500, data: null });
    else fail(new Error('offline'));
    await settle();
    if (outcome === 'saved') {
      ok(/Saved changes/.test(text(card(W, 'b1'))), outcome + ': the card then says it saved');
      await openEdit(W, 'b1');
      eq(box(W, 'institution').value, 'Rivergate Credit Union', outcome + ': Edit now starts from the saved record');
      W.$('rec-elabel').value = 'Renamed';
      await saveEdit(W);
      eq(patches(W)[1] && patches(W)[1].body, { label: 'Renamed' }, outcome + ': the next save sends only the name, never the old institution');
    } else {
      ok(/was not saved/.test(text(card(W, 'b1'))), outcome + ': the card says the change was not saved');
      await openEdit(W, 'b1');
      ok(!!card(W, 'b1').querySelector('#rec-edit'), outcome + ': and Edit opens again');
      eq(box(W, 'institution').value, 'Rivergate Community Bank', outcome + ': from the record as it still is');
    }
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: crashed — ' + (e && e.stack || e)); process.exit(1); });
