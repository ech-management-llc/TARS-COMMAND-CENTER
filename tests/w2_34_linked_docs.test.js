'use strict';
/* W2-34 — shared/fl-linked-docs.js, run (not grepped). Plain node, no dependencies.
   Run:  node tests/w2_34_linked_docs.test.js   (exit code 1 on failure)

   The component runs in a vm window with tests/mini_dom.js as its document and a fake flApi /
   flDocuments. Made-up data only (the fictitious "Rivergate" set).

     1. The escaper escapes all five characters; a hostile file name lands as text, never markup.
     2. Empty words per caller: construction default, sensitive default, strip default, caller's own;
        403 / signed out / expired / unreachable each say their own thing.
     3. Locked rendering: outside the Sensitive tile a sensitive kind shows no name and no download,
        only a button that asks the board to open the Sensitive Documents tile; unlocked shows it.
     4. Delete: an inline confirm; Cancel sends nothing; confirm sends DELETE for that id and reloads;
        the confirmation outlives the reload; 403 / 404 / 502 are worded.
     5. Edit: only changed fields are sent, a cleared field is sent as null, nothing changed sends
        nothing; "Saved." and the server's notice (a rename re-filed as protected) outlive the
        reload; 405 (route not deployed) says so; 422 shows the server's field words; a sensitive
        document is never offered a non-sensitive kind.
     6. Grouping (kind order, counts, newest first), filters and the filtered-empty words. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-linked-docs.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }

const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const ID3 = '33333333-3333-4333-8333-333333333333';
const ME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function world(opts) {
  opts = opts || {};
  const doc = createDocument('<div id="host"></div>');
  const calls = [];
  const answers = Object.assign({
    list: () => ({ ok: true, status: 200, data: [] }),
    del: () => ({ ok: true, status: 204, data: {} }),
    patch: () => ({ ok: true, status: 200, data: {} }),
    download: () => ({ ok: true, status: 200, data: { url: 'https://files.example.test/signed/abc' } }),
  }, opts.answers || {});
  const win = {
    document: doc, console, URL, setTimeout, clearTimeout,
    location: { origin: 'https://board.example.test', href: 'https://board.example.test/layers/x/artifact/index.html' },
    opened: [], posted: [],
  };
  win.window = win;
  win.open = (u) => { win.opened.push(u); return null; };
  win.parent = opts.noParent ? win : { postMessage: (m, o) => win.posted.push({ m, o }) };
  win.flApi = {
    authed: () => opts.signedIn !== false,
    authExpired: () => !!opts.expired,
    callX: async (method, p, body) => { calls.push({ fn: 'callX', method, path: p, body }); return answers.patch(method, p, body); },
  };
  win.flDocuments = {
    list: async (f) => { calls.push({ fn: 'list', filters: f }); return answers.list(f); },
    del: async (id) => { calls.push({ fn: 'del', id }); return answers.del(id); },
    downloadUrl: async (id) => { calls.push({ fn: 'downloadUrl', id }); return answers.download(id); },
    upload: async () => ({ ok: false, status: 500 }), link: async () => ({ ok: true, status: 201 }),
  };
  const ctx = vm.createContext(win);
  vm.runInContext(SRC, ctx, { filename: 'fl-linked-docs.js' });
  return { win, doc, calls, host: doc.getElementById('host'), LD: win.flLinkedDocs };
}
function rows(w) { return w.host.querySelectorAll('.fl-ldoc-row'); }
function text(w) { return w.host.textContent; }
function btnIn(el, label) {
  return Array.from(el.querySelectorAll('button')).find(b => b.textContent === label) || null;
}

const DOCS = [
  { id: ID1, name: 'Rivergate site plan.pdf', kind: 'blueprint', size_bytes: 2621440, uploaded_at: '2026-11-02T15:00:00Z', created_by: ME, entity_code: 'RIVERGATE_HOLD', notes: 'rev B' },
  { id: ID2, name: 'Framing quote.pdf', kind: 'quote', size_bytes: 40960, uploaded_at: '2026-11-03T15:00:00Z', created_by: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
  { id: ID3, name: 'Older blueprint.pdf', kind: 'blueprint', size_bytes: 900, uploaded_at: '2026-10-01T15:00:00Z' },
];

(async function main() {
  section('1. escaping');
  {
    const w = world();
    eq(w.LD.esc(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;', 'esc escapes all five characters');
    const hostile = [{ id: ID1, name: '<img src=x onerror="alert(1)">', kind: '<b>x</b>' }];
    const w2 = world({ answers: { list: () => ({ ok: true, status: 200, data: hostile }) } });
    w2.LD.mountStrip(w2.host, { target: 'property:' + ID1 });
    await settle();
    ok(w2.host.querySelectorAll('img').length === 0 && w2.host.querySelectorAll('b').length === 0, 'a hostile name and kind create no elements');
    ok(text(w2).indexOf('<img src=x onerror="alert(1)">') >= 0, 'the hostile name is shown as text');
  }

  section('2. empty words and list states');
  {
    let w = world();
    w.LD.mountCategory(w.host, { category: 'construction' });
    await settle();
    ok(text(w).indexOf('No construction files yet.') >= 0, 'construction default empty words');
    eq(w.calls[0].filters, { category: 'construction' }, 'the construction list asks for the category');

    w = world();
    w.LD.mountCategory(w.host, { category: 'sensitive' });
    await settle();
    ok(text(w).indexOf('No sensitive documents stored yet.') >= 0, 'sensitive default empty words (not the construction ones)');
    ok(text(w).indexOf('construction') < 0, 'no construction wording on the sensitive list');

    w = world();
    w.LD.mountStrip(w.host, { target: 'deal:' + ID2 });
    await settle();
    ok(text(w).indexOf('No documents linked to this record yet.') >= 0, 'strip default empty words');
    eq(w.calls[0].filters, { target: 'deal:' + ID2 }, 'the strip asks for its target');

    w = world();
    w.LD.mountStrip(w.host, { target: 'deal:' + ID2, emptyText: 'Nothing on this deal.' });
    await settle();
    ok(text(w).indexOf('Nothing on this deal.') >= 0, "the caller's own empty words win");

    w = world({ answers: { list: () => ({ ok: false, status: 404, data: null }) } });
    w.LD.mountStrip(w.host, { target: 'deal:' + ID2 });
    await settle();
    ok(text(w).indexOf('No documents linked to this record yet.') >= 0, 'a target 404 is an honest empty, not an error');

    w = world({ answers: { list: () => ({ ok: false, status: 403, data: null }) } });
    w.LD.mountCategory(w.host, { category: 'sensitive', forbiddenText: 'Limited to cleared principals.' });
    await settle();
    ok(text(w).indexOf('Limited to cleared principals.') >= 0, '403 shows the forbidden words');

    w = world({ answers: { list: () => ({ ok: false, status: 0, data: null }) } });
    w.LD.mountCategory(w.host, {});
    await settle();
    ok(text(w).indexOf('Could not reach Foundation Layer') >= 0, 'unreachable is worded');

    w = world({ answers: { list: () => ({ ok: false, status: 500, data: null }) } });
    w.LD.mountCategory(w.host, {});
    await settle();
    ok(text(w).indexOf('could not be loaded') >= 0, 'a server error is worded');

    w = world({ signedIn: false });
    w.LD.mountCategory(w.host, {});
    await settle();
    ok(text(w).indexOf('Sign in to see documents.') >= 0 && w.calls.length === 0, 'signed out: says so and asks nothing');

    w = world({ signedIn: false, expired: true });
    w.LD.mountCategory(w.host, {});
    await settle();
    ok(text(w).indexOf('Your session expired') >= 0, 'expired session is worded');
  }

  section('3. locked rendering for sensitive kinds');
  {
    const data = [{ id: ID1, name: '1099_Rivergate_Person_2025.pdf', kind: 'tax_form_1099', uploaded_at: '2026-11-01T10:00:00Z', size_bytes: 5000 },
                  { id: ID2, name: 'Plan.pdf', kind: 'blueprint' }];
    let w = world({ answers: { list: () => ({ ok: true, status: 200, data }) } });
    w.LD.mountStrip(w.host, { target: 'admin_record:' + ID3, canDelete: true, canEdit: true });
    await settle();
    const r = rows(w);
    eq(r.length, 2, 'both rows render');
    const locked = r[0];
    ok(locked.classList.contains('fl-ldoc-locked'), 'the sensitive row is marked locked');
    ok(locked.textContent.indexOf('1099_Rivergate_Person_2025') < 0, 'the locked row never shows the file name');
    ok(locked.textContent.indexOf('5 KB') < 0, 'the locked row shows no size');
    ok(!btnIn(locked, 'Download') && !btnIn(locked, 'Delete') && !btnIn(locked, 'Edit'), 'no download, delete or edit on a locked row');
    const go = btnIn(locked, 'Open in Sensitive Documents');
    ok(!!go, 'one button opens the Sensitive Documents tile');
    go.click();
    await settle();
    eq(w.win.posted, [{ m: { type: 'tcc:open-layer', layer: 'sensitive-documents' }, o: 'https://board.example.test' }], 'the board is asked to open that tile, same origin only');
    eq(w.calls.filter(c => c.fn === 'downloadUrl').length, 0, 'no download was asked for');
    ok(r[1].textContent.indexOf('Plan.pdf') >= 0 && !!btnIn(r[1], 'Download'), 'a plain row still downloads');

    w = world({ answers: { list: () => ({ ok: true, status: 200, data }) }, noParent: true });
    w.LD.mountStrip(w.host, { target: 'admin_record:' + ID3 });
    await settle();
    btnIn(rows(w)[0], 'Open in Sensitive Documents').click();
    await settle();
    ok(text(w).indexOf('Open the Sensitive Documents tile from the board') >= 0, 'standalone (no board): says where to go');

    w = world({ answers: { list: () => ({ ok: true, status: 200, data }) } });
    w.LD.mountCategory(w.host, { category: 'sensitive', unlocked: true, onOpen: async () => ({ ok: true, url: 'https://files.example.test/s/1' }) });
    await settle();
    ok(rows(w)[0].textContent.indexOf('1099_Rivergate_Person_2025.pdf') >= 0, 'unlocked (the Sensitive tile) shows the name');
    btnIn(rows(w)[0], 'Open').click();
    await settle();
    eq(w.win.opened, ['https://files.example.test/s/1'], 'onOpen url opens in a new tab');
    const a = rows(w)[0].querySelector('a.fl-ldoc-link');
    ok(a && a.getAttribute('href') === 'https://files.example.test/s/1' && a.getAttribute('rel').indexOf('noopener') >= 0, 'a fallback link stays in the row');

    w = world({ answers: { list: () => ({ ok: true, status: 200, data }) } });
    w.LD.mountCategory(w.host, { category: 'sensitive', unlocked: true, onOpen: async () => ({ ok: true, url: 'javascript:alert(1)' }) });
    await settle();
    btnIn(rows(w)[0], 'Open').click();
    await settle();
    eq(w.win.opened, [], 'a non-https url is never opened');
    ok(rows(w)[0].querySelector('a') === null, 'and never linked');

    w = world({ answers: { list: () => ({ ok: true, status: 200, data }) } });
    w.LD.mountCategory(w.host, { category: 'sensitive', unlocked: true, onOpen: async () => ({ ok: false, quiet: true }) });
    await settle();
    btnIn(rows(w)[0], 'Open').click();
    await settle();
    ok(rows(w)[0].querySelector('.fl-ldoc-inline') === null, 'a cancelled open says nothing');
  }

  section('4. delete');
  {
    let listCount = 0;
    const w = world({ answers: { list: () => { listCount++; return { ok: true, status: 200, data: listCount === 1 ? DOCS.slice(0, 1) : [] }; } } });
    w.LD.mountCategory(w.host, { canDelete: (d) => d.created_by === ME });
    await settle();
    const r = rows(w)[0];
    btnIn(r, 'Delete').click();
    ok(r.textContent.indexOf('Delete “Rivergate site plan.pdf”?') >= 0, 'an inline confirm names the file');
    btnIn(r, 'Cancel').click();
    eq(w.calls.filter(c => c.fn === 'del').length, 0, 'Cancel sends nothing');
    btnIn(r, 'Delete').click();
    btnIn(r, 'Delete for good').click();
    await settle();
    eq(w.calls.filter(c => c.fn === 'del'), [{ fn: 'del', id: ID1 }], 'confirm sends DELETE for that id');
    eq(listCount, 2, 'the list reloads after a delete');
    ok(text(w).indexOf('No construction files yet.') >= 0, 'the reloaded list is empty');
    ok(text(w).indexOf('Deleted “Rivergate site plan.pdf”.') >= 0, 'the confirmation is still on screen after the reload (fix C-2)');
    eq(w.host.querySelector('.fl-ldoc-note') && w.host.querySelector('.fl-ldoc-note').getAttribute('role'), 'status', 'as a status line above the list');

    const w2 = world({ answers: { list: () => ({ ok: true, status: 200, data: DOCS.slice(0, 2) }) } });
    w2.LD.mountCategory(w2.host, { canDelete: (d) => d.created_by === ME });
    await settle();
    ok(!btnIn(rows(w2)[1], 'Delete'), 'canDelete(doc) false: no Delete on that row');

    for (const [status, words] of [[403, 'Only the person who uploaded this file'], [404, 'no longer available'], [502, 'nothing was deleted'], [0, 'Could not reach']]) {
      const w3 = world({ answers: { list: () => ({ ok: true, status: 200, data: DOCS.slice(0, 1) }), del: () => ({ ok: false, status, data: null }) } });
      w3.LD.mountCategory(w3.host, { canDelete: true });
      await settle();
      const rr = rows(w3)[0];
      btnIn(rr, 'Delete').click(); btnIn(rr, 'Delete for good').click();
      await settle();
      ok(rr.textContent.indexOf(words) >= 0, 'delete ' + status + ' is worded: ' + words);
      ok(!!btnIn(rr, 'Delete for good') && !btnIn(rr, 'Delete for good').disabled, 'after a refused delete the confirm can be tried again');
    }
  }

  section('5. edit');
  {
    const ents = [{ code: 'RIVERGATE_HOLD', name: 'Rivergate Holdings' }, { code: 'RIVERGATE_OPS', name: 'Rivergate Ops' }];
    const w = world({ answers: { list: () => ({ ok: true, status: 200, data: DOCS.slice(0, 1) }) } });
    w.LD.mountCategory(w.host, { canEdit: true, entities: () => ents, editKinds: w.LD.CONSTRUCTION_KINDS });
    await settle();
    let r = rows(w)[0];
    btnIn(r, 'Edit').click();
    const inputs = r.querySelectorAll('.fl-ldoc-panel .fl-ldoc-in');
    eq(inputs.length, 4, 'name, type, company and notes');
    eq([inputs[0].value, inputs[1].value, inputs[2].value, inputs[3].value], ['Rivergate site plan.pdf', 'blueprint', 'RIVERGATE_HOLD', 'rev B'], 'the form starts from the document');
    ok(inputs[2].querySelectorAll('option').length === 3, 'company picker: no company + the two companies');
    btnIn(r, 'Save changes').click();
    await settle();
    eq(w.calls.filter(c => c.fn === 'callX').length, 0, 'nothing changed: nothing sent');
    ok(r.textContent.indexOf('Nothing changed.') >= 0, 'and says so');
    inputs[0].value = 'Rivergate site plan rev C.pdf';
    inputs[1].value = 'arch_drawing';
    inputs[2].value = '';
    inputs[3].value = '   ';
    btnIn(r, 'Save changes').click();
    await settle();
    const sent = w.calls.filter(c => c.fn === 'callX');
    eq(sent.length, 1, 'one PATCH');
    eq([sent[0].method, sent[0].path], ['PATCH', '/api/documents/' + ID1], 'PATCH /api/documents/{id}');
    eq(sent[0].body, { name: 'Rivergate site plan rev C.pdf', kind: 'arch_drawing', entity_code: null, notes: null }, 'only changed fields; cleared company and notes are null');
    eq(w.calls.filter(c => c.fn === 'list').length, 2, 'the list reloads after a save');
    ok(text(w).indexOf('Saved.') >= 0, '"Saved." is still on screen after the reload (fix C-2)');

    // the server did more than asked: a rename re-filed the document as protected, so it leaves
    // the construction list; its notice must reach the screen and outlive the reload (C-2 / S-3)
    {
      const NOTICE = 'The new name looks like a tax or identity form, so the document is now filed as protected (it opens from Sensitive Documents).';
      let n = 0;
      const wn = world({ answers: {
        list: () => { n++; return { ok: true, status: 200, data: n === 1 ? DOCS.slice(0, 2) : DOCS.slice(1, 2) }; },
        patch: () => ({ ok: true, status: 200, data: { id: ID1, kind: 'tax_form_1099', links_removed: 0, notice: NOTICE } }),
      } });
      const view = wn.LD.mountCategory(wn.host, { canEdit: true });
      await settle();
      const rn = Array.from(rows(wn)).find(x => x.getAttribute('data-doc-id') === ID1);
      btnIn(rn, 'Edit').click();
      rn.querySelectorAll('.fl-ldoc-panel .fl-ldoc-in')[0].value = '1099_NEC_2025.pdf';
      btnIn(rn, 'Save changes').click();
      await settle();
      eq(rows(wn).length, 1, 'the re-filed document has left this list');
      eq(wn.host.querySelector('.fl-ldoc-note').textContent, 'Saved. ' + NOTICE, "the server's notice is shown after the reload");
      view.rerender();
      ok(text(wn).indexOf(NOTICE) >= 0, 'a re-render (a filter change) keeps the notice');
      await view.reload();
      ok(text(wn).indexOf(NOTICE) < 0, 'a plain reload clears it');
    }

    const w2 = world({ answers: { list: () => ({ ok: true, status: 200, data: DOCS.slice(0, 1) }) } });
    w2.LD.mountCategory(w2.host, { canEdit: true });
    await settle();
    r = rows(w2)[0];
    btnIn(r, 'Edit').click();
    r.querySelectorAll('.fl-ldoc-panel .fl-ldoc-in')[0].value = '  ';
    btnIn(r, 'Save changes').click();
    await settle();
    ok(r.textContent.indexOf('The file needs a name.') >= 0 && w2.calls.filter(c => c.fn === 'callX').length === 0, 'an empty name is refused before sending');

    for (const [status, data, words] of [
      [405, { detail: 'Method Not Allowed' }, 'not available yet'],
      [422, { detail: [{ loc: ['body', 'name'], msg: 'String should have at most 140 characters' }] }, 'name: String should have at most 140 characters'],
      [403, { detail: 'only the document owner or genesis can move a document out of a sensitive kind' }, 'only the document owner or genesis'],
      [404, null, 'no longer available'],
      [0, null, 'Nothing was changed'],
    ]) {
      const w3 = world({ answers: { list: () => ({ ok: true, status: 200, data: DOCS.slice(0, 1) }), patch: () => ({ ok: false, status, data }) } });
      w3.LD.mountCategory(w3.host, { canEdit: true });
      await settle();
      const rr = rows(w3)[0];
      btnIn(rr, 'Edit').click();
      rr.querySelectorAll('.fl-ldoc-panel .fl-ldoc-in')[3].value = 'changed';
      btnIn(rr, 'Save changes').click();
      await settle();
      ok(rr.textContent.indexOf(words) >= 0, 'edit ' + status + ' is worded: ' + words);
      eq(w3.calls.filter(c => c.fn === 'list').length, 1, 'edit ' + status + ': no reload, the form stays');
    }

    {
      // CT3: under a record filter (?target=) the list also shows files seen only through that record;
      // a 404 on a save there is explained, not called "no longer available" while the file is listed
      const w5 = world({ answers: { list: () => ({ ok: true, status: 200, data: DOCS.slice(0, 1) }), patch: () => ({ ok: false, status: 404, data: { detail: 'document not found' } }) } });
      w5.LD.mountCategory(w5.host, { canEdit: true, target: 'property:' + ID1 });
      await settle();
      const rr = rows(w5)[0];
      btnIn(rr, 'Edit').click();
      rr.querySelectorAll('.fl-ldoc-panel .fl-ldoc-in')[3].value = 'changed';
      btnIn(rr, 'Save changes').click();
      await settle();
      ok(/through the record it is attached to/.test(rr.textContent) && /Nothing was changed/.test(rr.textContent), 'a 404 under a record filter says why the change was refused');
      ok(rr.textContent.indexOf('no longer available') < 0, 'and does not say the file is gone');
    }

    {
      // RB1: under a record filter, a viewer the caller's guess says sees the file directly (the
      // uploader, genesis, an owner with its company) gets a 404 only when the file is gone
      let listed = DOCS.slice(0, 1);
      const w6 = world({ answers: { list: () => ({ ok: true, status: 200, data: listed }), patch: () => ({ ok: false, status: 404, data: { detail: 'document not found' } }) } });
      w6.LD.mountCategory(w6.host, { canEdit: true, mayEditDirect: () => true, target: 'property:' + ID1 });
      await settle();
      const rr = rows(w6)[0];
      btnIn(rr, 'Edit').click();
      rr.querySelectorAll('.fl-ldoc-panel .fl-ldoc-in')[3].value = 'changed';
      listed = [];   // deleted by someone else since the list loaded
      btnIn(rr, 'Save changes').click();
      await settle();
      ok(text(w6).indexOf('through the record') < 0, 'a direct viewer is not told "seen through the record"');
      ok(w6.host.querySelector('.fl-ldoc-note') && w6.host.querySelector('.fl-ldoc-note').textContent === 'This file is no longer available to you.', 'it is told the file is no longer available');
      eq(w6.calls.filter(c => c.fn === 'list').length, 2, 'and the list is reloaded');
      eq(rows(w6).length, 0, 'the gone file leaves the list');

      // the guess saying "not direct" keeps the CT3 words
      const w7 = world({ answers: { list: () => ({ ok: true, status: 200, data: DOCS.slice(0, 1) }), patch: () => ({ ok: false, status: 404, data: null }) } });
      w7.LD.mountCategory(w7.host, { canEdit: true, mayEditDirect: () => false, target: 'property:' + ID1 });
      await settle();
      const r7 = rows(w7)[0];
      btnIn(r7, 'Edit').click();
      r7.querySelectorAll('.fl-ldoc-panel .fl-ldoc-in')[3].value = 'changed';
      btnIn(r7, 'Save changes').click();
      await settle();
      ok(/through the record it is attached to/.test(r7.textContent), 'not direct: the through-the-record words stay');
    }

    const sens = [{ id: ID1, name: 'W2 2025.pdf', kind: 'tax_form_w2' }];
    const w4 = world({ answers: { list: () => ({ ok: true, status: 200, data: sens }) } });
    w4.LD.mountCategory(w4.host, { category: 'sensitive', unlocked: true, canEdit: true, editKinds: ['general', 'blueprint', 'tax_form_w2', 'tax_form_1099'] });
    await settle();
    btnIn(rows(w4)[0], 'Edit').click();
    const kinds = Array.from(rows(w4)[0].querySelectorAll('.fl-ldoc-panel select')[0].querySelectorAll('option')).map(o => o.getAttribute('value'));
    eq(kinds, ['tax_form_w2', 'tax_form_1099'], 'a sensitive document is offered only sensitive kinds');
    eq(w4.LD.changedFields({ name: 'a', kind: 'k', entity_code: 'X', notes: 'n' }, { name: 'a', kind: 'k', entity_code: 'X', notes: 'n' }), {}, 'changedFields: identical is empty');
  }

  section('6. grouping, details line, filters');
  {
    const w = world({ answers: { list: () => ({ ok: true, status: 200, data: DOCS }) } });
    const h = w.LD.mountCategory(w.host, { groupBy: 'kind', kindOrder: w.LD.CONSTRUCTION_KINDS, meId: ME });
    await settle();
    const heads = Array.from(w.host.querySelectorAll('.fl-ldoc-group')).map(g => g.textContent);
    eq(heads, ['Blueprint (2)', 'Quote — cost, cleared principals only (1)'], 'groups in kind order with counts; cost marked');
    const names = Array.from(w.host.querySelectorAll('.fl-ldoc-name')).map(n => n.textContent);
    eq(names, ['Rivergate site plan.pdf', 'Older blueprint.pdf', 'Framing quote.pdf'], 'newest first inside a group');
    const meta = rows(w)[0].querySelector('.fl-ldoc-meta').textContent;
    ok(/Uploaded Nov [23], 2026/.test(meta) && meta.indexOf('2.5 MB') >= 0 && meta.indexOf('Company RIVERGATE_HOLD') >= 0 && meta.indexOf('by you') >= 0, 'details line: date, size, company, by you (' + meta + ')');
    ok(rows(w)[1].querySelector('.fl-ldoc-meta').textContent.indexOf('by you') < 0, 'another uploader is not "you"');
    h.set({ filter: (d) => d.kind === 'quote' });
    eq(rows(w).length, 1, 'a filter re-renders without asking the server again');
    eq(w.calls.filter(c => c.fn === 'list').length, 1, 'no second list call for a filter');
    h.set({ filter: () => false, filteredEmptyText: 'No construction files match these filters.' });
    ok(text(w).indexOf('No construction files match these filters.') >= 0, 'filtered-empty words');
    await h.update({ target: 'property:' + ID1, filter: null });
    eq(w.calls[w.calls.length - 1].filters, { target: 'property:' + ID1, category: 'construction' }, 'update() asks the server for the target');
    eq(w.LD.fmtSize(900), '900 bytes', 'size in bytes');
    eq(w.LD.fmtSize(40960), '40 KB', 'size in KB');
    eq(w.LD.kindLabel('arch_drawing'), 'Architectural drawing', 'kind label');
    eq(w.LD.kindLabel('new_kind'), 'New kind', 'unknown kind gets a plain label');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  CRASH: ' + (e && e.stack || e)); process.exit(1); });
