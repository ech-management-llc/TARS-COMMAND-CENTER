#!/usr/bin/env node
'use strict';
/* W5-06b (board half) — the vendor's agreement to work-order texts. Plain node, no dependencies, made-up data only.
   Run:  node tests/w5_06b_vendor_consent.test.js   (exit code 1 on failure)

   The server texts a vendor only when its record holds details.sms_consent === true (the JSON boolean;
   work_order_dispatch.recipient_for). So the Vendors & Professionals page:
     1. has a field under the key sms_consent labelled "Agreed to work-order texts";
     2. saves it on the add form as the boolean true (never "true" or "Yes"), and leaves it out when not picked;
     3. on edit: a stored true opens picked and an untouched save sends nothing; un-picking sends null (removed);
        picking it on a record without it sends true;
     4. a stored value that is not exactly true (an older "Yes") does not count: the card says so, the edit form opens
        empty with a sentence, an untouched save keeps it, picking sends true, and its Remove tick sends null;
     5. the card shows the agreement in words, escaped. */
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

const PAGE = read('layers/vendors-professionals/artifact/index.html');

function runPage(records, patchAnswer) {
  const doc = createDocument('<div class="art-wrap"><div id="rec-root"></div></div>');
  const sent = [];
  const win = { document: doc, console, setTimeout, clearTimeout, confirm: () => true, addEventListener() {} };
  win.window = win;
  win.flApi = {
    authed: () => true, authExpired: () => false,
    callX: (method, p, body) => {
      sent.push({ op: method, path: p, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
      return Promise.resolve(patchAnswer ? patchAnswer(body) : { ok: false, status: 0, data: null });
    },
  };
  win.flRecords = {
    listX: () => Promise.resolve({ ok: true, status: 200, data: JSON.parse(JSON.stringify(records || [])) }),
    create: (payload) => { sent.push({ op: 'create', payload: JSON.parse(JSON.stringify(payload)) }); return Promise.resolve(Object.assign({ id: 'new-1' }, payload)); },
    del: () => Promise.resolve({}),
  };
  win.flEntities = { list: () => Promise.resolve([]) };
  win.flProperties = { list: () => Promise.resolve([]) };
  const ctx = vm.createContext(win);
  vm.runInContext(read('shared/fl-labels.js'), ctx, { filename: 'fl-labels.js' });
  vm.runInContext(read('shared/fl-records-tile.js'), ctx, { filename: 'fl-records-tile.js' });
  const m = PAGE.match(/<script>\s*try\s*\{([\s\S]*?FLRecordsTile\.mount\([\s\S]*?)\}\s*catch\s*\(e\)\s*\{\s*\}\s*<\/script>/);
  ok(!!m, 'found the page mount script');
  if (m) vm.runInContext(m[1], ctx, { filename: 'vendors (mount)' });
  return { doc, win, sent, $: (id) => doc.getElementById(id) };
}
const card = (W, id) => Array.from(W.doc.querySelectorAll('#rec-list .rec-card')).filter((c) => c.getAttribute('data-rec') === id)[0];
const ebox = (W) => W.doc.querySelector('#rec-edit [data-k="sms_consent"]');
const patches = (W) => W.sent.filter((s) => s.op === 'PATCH');
async function openEdit(W, id) { click(card(W, id).querySelector('.rec-edit-btn')); await settle(); }
async function saveEdit(W) { click(W.doc.querySelector('#rec-edit .rec-esave')); await settle(); }
const vendor = (details) => ({ id: 'v1', kind: 'vendor', label: 'Rivergate Plumbing', retention: '7yr', details: Object.assign({ phone: '555-010-0142' }, details) });
const okPatch = (rec) => () => ({ ok: true, status: 200, data: rec });

(async function main() {
  section('1. the field');
  ok(/key:\s*'sms_consent',\s*label:\s*'Agreed to work-order texts',\s*type:\s*'yes'/.test(PAGE), 'the vendors page declares sms_consent, labelled "Agreed to work-order texts"');

  section('2. the add form saves the boolean true');
  {
    const W = runPage([]);
    await settle();
    const b = W.doc.querySelector('#rec-form [data-k="sms_consent"]');
    ok(!!b && b.localName === 'select', 'the add form has a choice for it');
    eq(Array.from(b.querySelectorAll('option')).map((o) => o.getAttribute('value')), ['', 'yes'], 'two choices: not recorded, and agreed');
    W.$('rec-label').value = 'Rivergate Plumbing';
    b.value = 'yes';
    click(W.$('rec-save')); await settle();
    const c = W.sent.filter((s) => s.op === 'create')[0];
    ok(c && c.payload.details && c.payload.details.sms_consent === true, 'saved as the JSON boolean true (got ' + JSON.stringify(c && c.payload.details) + ')');

    const W2 = runPage([]);
    await settle();
    W2.$('rec-label').value = 'Elm Street Electric';
    W2.doc.querySelector('#rec-form [data-k="phone"]').value = '555-010-0199';
    click(W2.$('rec-save')); await settle();
    const c2 = W2.sent.filter((s) => s.op === 'create')[0];
    eq(c2 && c2.payload.details, { phone: '555-010-0199' }, 'not picked: the key is left out (not recorded), never false');
  }

  section('3. edit');
  {
    const W = runPage([vendor({ sms_consent: true })], okPatch(vendor({})));
    await settle();
    ok(/Agreed to work-order texts/.test(text(card(W, 'v1'))) && /Yes — agreed to get work-order texts/.test(text(card(W, 'v1'))), 'the card shows the agreement in words');
    await openEdit(W, 'v1');
    eq(ebox(W) && ebox(W).value, 'yes', 'a stored true opens picked');
    await saveEdit(W);
    eq(patches(W).length, 0, 'an untouched save sends nothing');
    ebox(W).value = '';
    await saveEdit(W);
    eq(patches(W)[0] && patches(W)[0].body, { details: { sms_consent: null } }, 'un-picking sends null (the agreement is removed)');

    const N = runPage([vendor({})], okPatch(vendor({ sms_consent: true })));
    await settle();
    await openEdit(N, 'v1');
    eq(ebox(N).value, '', 'no agreement on file opens unpicked');
    await saveEdit(N);
    eq(patches(N).length, 0, 'and an untouched save sends nothing');
    ebox(N).value = 'yes';
    await saveEdit(N);
    const body = patches(N)[0] && patches(N)[0].body;
    ok(body && body.details && body.details.sms_consent === true && Object.keys(body.details).length === 1, 'picking sends exactly {sms_consent: true} (got ' + JSON.stringify(body) + ')');
  }

  section('4. a stored value that is not exactly true does not count');
  {
    const W = runPage([vendor({ sms_consent: 'Yes' })], okPatch(vendor({ sms_consent: true })));
    await settle();
    ok(/not counted/.test(text(card(W, 'v1'))), 'the card says an older "Yes" is not counted');
    await openEdit(W, 'v1');
    eq(ebox(W).value, '', 'the edit form opens empty');
    ok(/does not count/.test(text(W.$('rec-efm-sms_consent'))), 'with a sentence under the box');
    await saveEdit(W);
    eq(patches(W).length, 0, 'an untouched save keeps it (nothing sent)');
    ebox(W).value = 'yes';
    await saveEdit(W);
    ok(patches(W)[0] && patches(W)[0].body.details.sms_consent === true, 'picking records the boolean true');

    const R = runPage([vendor({ sms_consent: 'Yes' })], okPatch(vendor({})));
    await settle();
    await openEdit(R, 'v1');
    const tickBox = R.doc.querySelector('#rec-edit .rec-xdel[data-x="sms_consent"]');
    ok(!!tickBox, 'it has its own Remove tick');
    tickBox.checked = true;
    await saveEdit(R);
    eq(patches(R)[0] && patches(R)[0].body, { details: { sms_consent: null } }, 'the Remove tick sends null');
  }

  section('5. escaped');
  {
    RAW.length = 0;
    const EVIL = '<img src=x onerror="alert(1)">\'&';
    const W = runPage([vendor({ sms_consent: EVIL })]);
    await settle();
    await openEdit(W, 'v1');
    const all = RAW.join('\n');
    ok(all.indexOf('<img') < 0 && !W.doc.querySelector('img'), 'a hostile stored value never becomes markup');
    ok(all.indexOf('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;&amp;') >= 0, 'it is escaped, all five characters');
  }

  console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: crashed: ' + (e && e.stack || e)); process.exit(1); });
