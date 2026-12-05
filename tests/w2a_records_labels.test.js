#!/usr/bin/env node
'use strict';
/* Wave 2a integration — plain words on the four records tiles (Personal Information, Accounts,
   Loans & Lenders, Vendors & Professionals). Plain node, no dependencies, made-up data only.
   Run:  node tests/w2a_records_labels.test.js   (exit code 1 on failure)

     1. The four pages load shared/fl-labels.js before shared/fl-records-tile.js, after fl-api.js,
        with the same cache-bust token as their neighbours, and every kind and retention code a
        page mounts with has plain words in the map.
     2. Each real page, run as written against tests/mini_dom.js with a fake API: the retention
        badge, the add-form's retention line and the record kind show plain words, never the stored
        code. What is SENT on a save is still the stored code.
     3. A code the map does not know is shown humanized, never hidden. With the map missing from the
        page the tile still tells the truth (the stored value), and still escapes it.
     4. The escaper covers all five characters (& < > " '): values from the API and from the page's
        config reach the page escaped, in text and in attributes, on every path the tile draws. */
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

// Every string the tile hands to innerHTML, as written (before the test document parses it): the
// parsed document cannot tell '&#39;' from a bare apostrophe, the raw string can.
const RAW = [];
const inner = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
Object.defineProperty(Element.prototype, 'innerHTML', {
  configurable: true,
  get() { return inner.get.call(this); },
  set(v) { RAW.push(String(v)); inner.set.call(this, v); },
});

const TILE_SRC = read('shared/fl-records-tile.js');
const LABELS_SRC = read('shared/fl-labels.js');
const LB = require('../shared/fl-labels.js');

const PAGES = [
  { id: 'accounts-banking', kind: 'bank_account', words: 'Bank account' },
  { id: 'loans-lenders', kind: 'loan', words: 'Loan' },
  { id: 'personal-information', kind: 'personal_info', words: 'Personal information' },
  { id: 'vendors-professionals', kind: 'vendor', words: 'Vendor or professional' },
];
const pageHtml = (id) => read('layers/' + id + '/artifact/index.html');

/* A page's world: a document with #rec-root, a fake signed-in API, and the tile's helpers.
   opts: records, entities, labels (false = the map is not on the page), signedOut, listStatus */
function world(opts) {
  opts = opts || {};
  const doc = createDocument('<div class="art-wrap"><div id="rec-root"></div></div>');
  const sent = [];
  const win = { document: doc, console, setTimeout, clearTimeout, confirm: () => true, addEventListener() {} };
  win.window = win;
  win.flApi = { authed: () => !opts.signedOut, authExpired: () => false };
  win.flRecords = {
    listX: (kind) => {
      sent.push({ op: 'list', kind });
      const status = opts.listStatus || 200;
      // a fresh copy each time: the tile adds a saved record to the array it was given
      const data = JSON.parse(JSON.stringify(opts.records || []));
      return Promise.resolve({ ok: status === 200, status, data: status === 200 ? data : null });
    },
    create: (payload) => {
      sent.push({ op: 'create', payload: JSON.parse(JSON.stringify(payload)) });
      return Promise.resolve(Object.assign({ id: 'new-1' }, payload));
    },
    del: () => Promise.resolve({ ok: true }),
  };
  win.flEntities = { list: () => Promise.resolve(opts.entities || []) };
  const ctx = vm.createContext(win);
  const run = (src, name) => vm.runInContext(src, ctx, { filename: name });
  return { doc, win, sent, run, $: (id) => doc.getElementById(id) };
}

// Run a real page the way the browser would: its script tags in the order the page lists them. The
// label map and the tile are the real files; the page's own mount script is run as written. The other
// helpers (auth, API, state, settings) are the fakes above.
function runPage(id, opts) {
  const W = world(opts);
  const html = pageHtml(id);
  const ran = [];
  const re = /<script(?:\s+src="([^"]*)")?>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) {
    const src = m[1] ? m[1].replace(/\?.*$/, '') : null;
    if (src && /shared\/fl-labels\.js$/.test(src)) { W.run(LABELS_SRC, 'fl-labels.js'); ran.push('labels'); }
    else if (src && /shared\/fl-records-tile\.js$/.test(src)) { W.run(TILE_SRC, 'fl-records-tile.js'); ran.push('tile'); }
    else if (!src && /FLRecordsTile\.mount\(/.test(m[2])) {
      // the page wraps its mount in try/catch: run the same call without it, so a crash fails the test
      const body = m[2].replace(/^\s*try\s*\{/, '').replace(/\}\s*catch\s*\(e\)\s*\{\s*\}\s*$/, '');
      ok(body !== m[2] && !/\bcatch\b/.test(body), id + ': the mount script was unwrapped from its try/catch');
      W.run(body, id + '/index.html (mount)'); ran.push('mount');
    }
  }
  W.ran = ran;
  return W;
}

// Mount the tile directly with a config of the test's own.
function mountTile(cfg, opts) {
  const W = world(opts);
  if (!opts || opts.labels !== false) W.run(LABELS_SRC, 'fl-labels.js');
  W.run(TILE_SRC, 'fl-records-tile.js');
  W.win.FLRecordsTile.mount(cfg);
  return W;
}

const BASE_CFG = {
  kind: 'bank_account', title: 'Accounts', icon: 'A', labelLabel: 'Account nickname', entityLink: true,
  retentionDefault: '7yr',
  fields: [
    { key: 'institution', label: 'Institution', type: 'text', ph: 'Rivergate Bank' },
    { key: 'type', label: 'Type', type: 'select', options: ['Checking', 'Savings'] },
    { key: 'last4', label: 'Last 4', type: 'text', digits: 4, why: 'the full number does not belong here' },
  ],
};
const cfgWith = (over) => Object.assign({}, BASE_CFG, over || {});

(async function main() {
  /* ── 1. the pages ── */
  section('1. the four records pages load the label map');
  PAGES.forEach((p) => {
    const html = pageHtml(p.id);
    const tags = Array.from(html.matchAll(/<script src="\.\.\/\.\.\/\.\.\/shared\/([\w.-]+\.js)(\?v=[^"]*)?"><\/script>/g))
      .map((m) => ({ file: m[1], token: m[2] || '', at: m.index }));
    const find = (f) => tags.filter((t) => t.file === f);
    const lab = find('fl-labels.js'), tile = find('fl-records-tile.js'), api = find('fl-api.js');
    eq(lab.length, 1, p.id + ': one fl-labels.js script tag');
    eq(tile.length, 1, p.id + ': one fl-records-tile.js script tag');
    if (lab.length !== 1 || tile.length !== 1) return;
    ok(lab[0].at < tile[0].at, p.id + ': fl-labels.js loads before fl-records-tile.js');
    ok(tags[tags.indexOf(tile[0]) - 1] === lab[0], p.id + ': fl-labels.js is the tag right before fl-records-tile.js');
    ok(api.length === 1 && api[0].at < lab[0].at, p.id + ': fl-labels.js loads after fl-api.js');
    eq(lab[0].token, tile[0].token, p.id + ': fl-labels.js carries the same cache-bust token as fl-records-tile.js');
    eq(Array.from(new Set(tags.map((t) => t.token))).length, 1, p.id + ': one cache-bust token across the shared script tags');
    ok(fs.existsSync(path.join(ROOT, 'shared', 'fl-labels.js')), p.id + ': the file the tag asks for exists');
    // the codes this page mounts with are codes the map has words for
    const kind = (html.match(/\bkind:\s*'([^']+)'/) || [])[1];
    const ret = (html.match(/\bretentionDefault:\s*'([^']+)'/) || [])[1];
    eq(kind, p.kind, p.id + ': mounts the kind this test expects');
    ok(LB.has('record_kind', kind), p.id + ': the map has plain words for kind ' + kind);
    eq(LB.label('record_kind', kind), p.words, p.id + ': the words for its kind');
    ok(!!ret && LB.has('retention', ret), p.id + ': the map has plain words for its retention default (' + ret + ')');
  });

  /* ── 2. each real page, run as written ── */
  section('2. the pages show plain words, and still send the stored code');
  for (const p of PAGES) {
    const records = [
      { id: 'r1', label: 'Rivergate sample one', retention: '7yr', entity_code: 'RVG', details: {} },
      { id: 'r2', label: 'Rivergate sample two', retention: 'permanent', details: {} },
      { id: 'r3', label: 'Rivergate sample three', retention: '3yr', details: {} },
      { id: 'r4', label: 'Rivergate sample four', details: {} },
    ];
    const W = runPage(p.id, { records, entities: [{ code: 'RVG', name: 'Rivergate Holdings' }] });
    eq(W.ran, ['labels', 'tile', 'mount'], p.id + ': the page ran the map, then the tile, then its mount');
    ok(!!W.win.FLLabels && typeof W.win.FLLabels.label === 'function', p.id + ': the map is on the page');
    await settle();
    eq(W.sent[0], { op: 'list', kind: p.kind }, p.id + ': the list is asked for by the stored kind');

    const badges = Array.from(W.doc.querySelectorAll('#rec-list .rec-ret')).map(text);
    eq(badges, ['Keep 7 years', 'Keep permanently', 'Keep 3 years'], p.id + ': retention badges read as plain words (none for a record without one)');
    const listText = text(W.$('rec-list'));
    ok(!/retain:/.test(listText) && !/\b7yr\b/.test(listText) && !/\b3yr\b/.test(listText), p.id + ': no stored retention code in the list');

    const hint = Array.from(W.doc.querySelectorAll('#rec-form .rec-hint')).map(text).filter((t) => /^Retention:/.test(t));
    eq(hint.length, 1, p.id + ': the add-form states the retention');
    ok(/^Retention: Keep 7 years · /.test(hint[0] || ''), p.id + ': the add-form says "Keep 7 years" (got ' + JSON.stringify(hint[0]) + ')');
    ok(!/\b7yr\b/.test(text(W.$('rec-form'))), p.id + ': no stored retention code on the add-form');

    const note = text(W.doc.querySelector('.wire-note'));
    // B6: the note is plain words (it used to read "Saved to /api/admin-records (RLS-scoped, <kind>)")
    ok(note.indexOf('Saved to your account as: ' + p.words + '.') >= 0, p.id + ': the record kind reads "' + p.words + '" (got ' + JSON.stringify(note) + ')');
    ok(!/\/api\/|RLS|admin-records/.test(note), p.id + ': the note names no route and no database term');
    ok(note.indexOf('kind=') < 0 && (p.kind === p.words.toLowerCase() || note.indexOf(p.kind) < 0), p.id + ': the stored kind code is not on the page');

    // a save still sends the stored codes
    W.$('rec-label').value = 'Rivergate sample five';
    click(W.$('rec-save'));
    await settle();
    const created = W.sent.filter((s) => s.op === 'create');
    eq(created.length, 1, p.id + ': one save went out');
    eq(created[0] && created[0].payload.kind, p.kind, p.id + ': the save sends the stored kind');
    eq(created[0] && created[0].payload.retention, '7yr', p.id + ': the save sends the stored retention code, not the words');
    eq(text(W.doc.querySelector('#rec-list .rec-card .rec-ret')), 'Keep 7 years', p.id + ': the new record\'s badge reads as plain words');
  }

  /* ── 3. a code the map does not know; the map missing ── */
  section('3. unknown codes are shown, never hidden; the tile is honest without the map');
  {
    const W = mountTile(cfgWith({ kind: 'storage_unit', retentionDefault: 'until_sold' }),
      { records: [{ id: 'u1', label: 'Rivergate unit', retention: '10yr' }, { id: 'u2', label: 'Rivergate two', retention: 'until_sold' }] });
    await settle();
    eq(Array.from(W.doc.querySelectorAll('.rec-ret')).map(text), ['10yr', 'Until sold'], 'an unknown retention code is shown humanized');
    eq(text(W.doc.querySelector('#rec-form .rec-hint b')), 'Until sold', 'an unknown retention default is shown humanized');
    ok(text(W.doc.querySelector('.wire-note')).indexOf('Saved to your account as: Storage unit.') >= 0, 'an unknown kind is shown humanized');
  }
  {
    const W = mountTile(cfgWith(), { labels: false, records: [{ id: 'n1', label: 'Rivergate plain', retention: '7yr' }] });
    await settle();
    ok(!W.win.FLLabels, 'this world has no label map');
    eq(text(W.doc.querySelector('.rec-ret')), 'retain: 7yr', 'without the map the badge shows the stored value');
    eq(text(W.doc.querySelector('#rec-form .rec-hint b')), '7yr', 'without the map the add-form shows the stored value');
    ok(text(W.doc.querySelector('.wire-note')).indexOf('Saved to your account as: kind=bank_account.') >= 0, 'without the map the kind shows as stored');
    eq(text(W.doc.querySelector('.rec-label')), 'Rivergate plain', 'and the record still draws');
  }
  {
    // a map that answers nothing (a broken or older copy) falls back the same way: never a blank badge
    const W = world({ records: [{ id: 'b1', label: 'Rivergate blank', retention: '7yr' }] });
    W.win.FLLabels = { label: () => '' };
    W.run(TILE_SRC, 'fl-records-tile.js');
    W.win.FLRecordsTile.mount(cfgWith());
    await settle();
    eq(text(W.doc.querySelector('.rec-ret')), 'retain: 7yr', 'a map with no answer never leaves an empty badge');
  }
  {
    // signed out: the kind still reads as plain words, and nothing is asked of the API
    const W = mountTile(cfgWith(), { signedOut: true });
    await settle();
    ok(text(W.doc.querySelector('.wire-note')).indexOf('Saved to your account as: Bank account.') >= 0, 'signed out, the kind still reads as plain words');
    eq(W.sent.length, 0, 'signed out, nothing is asked of the API');
    ok(/SIGN IN REQUIRED/.test(text(W.$('rec-auth'))), 'signed out, the sign-in card shows');
  }

  /* ── 4. the escaper ── */
  section('4. all five characters are escaped, on every path');
  const escFn = TILE_SRC.match(/function esc\(s\) \{[\s\S]*?\n  \}/);
  ok(!!escFn, 'the tile has its own esc()');
  if (escFn) {
    const esc = vm.runInNewContext('(' + escFn[0] + ')');
    eq(esc('&<>"\''), '&amp;&lt;&gt;&quot;&#39;', 'esc() escapes & < > " \'');
    eq(esc(null), '', 'esc(null) is empty');
    eq(esc(0), '0', 'esc(0) keeps a real zero');
    eq(esc('O\'Brien & "Sons" <b>'), 'O&#39;Brien &amp; &quot;Sons&quot; &lt;b&gt;', 'a name with all five');
  }
  eq((TILE_SRC.match(/function esc\(/g) || []).length, 1, 'one escaper in the file');
  ok(!/\bon(click|change|input|keydown|error|load)\s*=/.test(TILE_SRC), 'no inline event handlers in the tile');

  // hostile values, each with its own marker so a leak names the field
  const H = (tag) => tag + '\'q"d<img src=x onerror=alert(1)>&z';
  const E = (tag) => tag + '&#39;q&quot;d&lt;img src=x onerror=alert(1)&gt;&amp;z';
  const hostileRecords = [{
    id: H('ID'), label: H('LABEL'), entity_code: H('ENT'), retention: H('RET'), notes: H('NOTES'),
    details: { institution: H('DETAIL'), type: H('TYPEVAL') }, documents: [],
  }];
  const hostileCfg = {
    kind: H('KIND'), title: H('TITLE'), icon: H('ICON'), labelLabel: H('LABLAB'), entityLink: true,
    retentionDefault: H('RETDEF'),
    fields: [
      { key: 'institution', label: H('FLABEL'), type: 'text', ph: H('PH'), hint: H('HINT'), suffix: H('SUFFIX') },
      { key: 'type', label: 'Type', type: 'select', options: [H('OPT')] },
      { key: 'memo', label: 'Memo', type: 'textarea', ph: H('TAPH') },
      { key: 'last4', label: H('DLABEL'), type: 'text', digits: 4, why: H('WHY') },
    ],
  };
  // with the map, an unknown code is humanized before it is escaped ('_' and '-' become spaces, the first
  // letter is capitalised): these markers have neither, so they come through unchanged either way
  const TAGS = ['ID', 'LABEL', 'ENT', 'RET', 'NOTES', 'DETAIL', 'TYPEVAL', 'KIND', 'TITLE', 'ICON', 'LABLAB', 'RETDEF',
    'FLABEL', 'PH', 'HINT', 'SUFFIX', 'OPT', 'TAPH', 'ENTCODE', 'ENTNAME'];

  for (const withMap of [true, false]) {
    const tag = withMap ? 'with the map' : 'without the map';
    RAW.length = 0;
    const W = mountTile(hostileCfg, {
      labels: withMap, records: hostileRecords,
      entities: [{ code: H('ENTCODE'), name: H('ENTNAME') }],
    });
    await settle();
    const raw = RAW.join('\n');
    ok(RAW.length >= 3 && raw.indexOf('rec-card') >= 0 && raw.indexOf('rec-form') >= 0, tag + ': the tile drew the page, the form and the list (' + RAW.length + ' writes)');
    TAGS.forEach((t) => {
      ok(raw.indexOf(E(t)) >= 0, tag + ': ' + t + ' reaches the page escaped, all five characters');
      ok(raw.indexOf(t + '\'') < 0, tag + ': ' + t + ' never reaches the page with a bare apostrophe');
      ok(raw.indexOf(t + '&#39;q"') < 0, tag + ': ' + t + ' never reaches the page with a bare double quote');
    });
    ok(raw.indexOf('<img') < 0, tag + ': no value became an element in the markup');
    // and in the parsed page: nothing was injected, and the values read back exactly as stored
    eq(W.doc.querySelectorAll('img').length, 0, tag + ': no injected element in the document');
    eq(W.doc.querySelectorAll('[onerror]').length, 0, tag + ': no injected handler attribute');
    eq(text(W.doc.querySelector('.rec-label')), H('LABEL'), tag + ': the record name reads back exactly as stored');
    eq(text(W.doc.querySelector('.rec-ent')), H('ENT'), tag + ': the company code reads back exactly as stored');
    eq(text(W.doc.querySelector('.rec-notes')), H('NOTES'), tag + ': the notes read back exactly as stored');
    const del = W.doc.querySelector('.rec-del');
    eq(del && del.getAttribute('data-id'), H('ID'), tag + ': the delete button carries the whole id in one attribute');
    eq(del && del.getAttribute('title'), 'Delete this record', tag + ': and the id did not spill into the next attribute');
    const opts = Array.from(W.doc.querySelectorAll('#rec-form select[data-k="type"] option')).map((o) => o.getAttribute('value'));
    eq(opts, ['', H('OPT')], tag + ': a select option carries its whole value in one attribute');
    const ents = Array.from(W.doc.querySelectorAll('#rec-entity option')).map((o) => o.getAttribute('value'));
    eq(ents, ['', H('ENTCODE')], tag + ': the company option carries its whole code in one attribute');
    const ph = W.doc.querySelector('#rec-form input[data-k="institution"]');
    eq(ph && ph.getAttribute('placeholder'), H('PH'), tag + ': a placeholder carries its whole text in one attribute');
    eq(text(W.doc.querySelector('.rec-ret')), withMap ? H('RET') : 'retain: ' + H('RET'), tag + ': the retention value is shown as text');
    ok(text(W.doc.querySelector('.wire-note')).indexOf((withMap ? '' : 'kind=') + H('KIND')) >= 0, tag + ': the kind is shown as text');

    // the digit box's sentence and the save's messages are built as HTML too
    RAW.length = 0;
    const box = W.doc.querySelector('#rec-form input[data-k="last4"]');
    ok(!!box, tag + ': the digit box is on the form');
    if (!box) continue;
    box.value = '12';
    W.$('rec-label').value = 'Rivergate hostile';
    click(W.$('rec-save'));
    await settle();
    const raw2 = RAW.join('\n');
    eq(W.sent.filter((s) => s.op === 'create').length, 0, tag + ': a short digit entry blocks the save');
    ok(/Nothing was saved\./.test(text(W.$('rec-msg'))), tag + ': and says nothing was saved');
    ok(raw2.indexOf(E('DLABEL')) >= 0 && raw2.indexOf('DLABEL\'') < 0, tag + ': the field name in that sentence is escaped');
    eq(W.doc.querySelectorAll('img').length, 0, tag + ': the sentence injected nothing');

    RAW.length = 0;
    box.value = '1234';
    W.win.flRecords.create = (payload) => {
      W.sent.push({ op: 'create', payload });
      return Promise.resolve({ id: 'n9', label: payload.label, entity_code: H('SAVEDENT') });
    };
    click(W.$('rec-save'));
    await settle();
    const raw3 = RAW.join('\n');
    eq(W.sent.filter((s) => s.op === 'create').length, 1, tag + ': a full entry saves');
    ok(raw3.indexOf(E('SAVEDENT')) >= 0 && raw3.indexOf('SAVEDENT\'') < 0, tag + ': the company code in the saved message is escaped');
    ok(/Saved\./.test(text(W.$('rec-msg'))) && text(W.$('rec-msg')).indexOf(H('SAVEDENT')) >= 0, tag + ': and reads back exactly as the server sent it');
    eq(W.doc.querySelectorAll('img').length, 0, tag + ': the saved message injected nothing');
  }

  // the refused and the empty states draw the title: escaped there too
  for (const st of [{ listStatus: 403, tag: 'refused (403)' }, { records: [], tag: 'empty list' }]) {
    RAW.length = 0;
    const W = mountTile(hostileCfg, st);
    await settle();
    const raw = RAW.join('\n');
    ok(raw.indexOf('TITLE\'') < 0 && raw.indexOf('<img') < 0, st.tag + ': the title is escaped');
    eq(W.doc.querySelectorAll('img').length, 0, st.tag + ': nothing injected');
    if (st.listStatus) ok(/NO ACCESS/.test(text(W.$('rec-auth'))), st.tag + ': a refusal is a permission answer');
    else ok(/No .* records yet/.test(text(W.$('rec-list'))), st.tag + ': an empty list says so');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: crashed — ' + (e && e.stack || e)); process.exit(1); });
