'use strict';
/* W4-12 — the People section of the Employees screen (layers/employees/artifact/people.js). Plain node, no
   dependencies. Run:  node tests/w4_12_people.test.js   (exit code 1 on failure)

   1. start(): signed out makes zero calls; /kinds without 'employee' gives the not-applied sentence; readable:false
      gives the locked sentence and no list call; live mounts the records tile exactly once with the People config;
      404 and 500 each get their own sentence; a thrown call is the error sentence
   2. CONFIG: rootId, kind, the field keys in order, ssn_last4 digits 4, every select's options byte-equal to the
      patterns FL's patch 072 declares
   3. kindState is pure; esc escapes all five characters
   4. static scan: no PUT, no /api/me, no fl_area_hire keys, no localStorage, no inline handlers
   5. the real shared/fl-records-tile.js with the People config: a record named <img onerror> renders as text; FL's
      422 for a full SSN is shown next to the box and nothing changes; a refused create adds nothing to the list
   Made-up data only (the Rivergate set). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const PEOPLE_REL = 'layers/employees/artifact/people.js';
const PEOPLE_SRC = read(PEOPLE_REL);
const TILE_SRC = read('shared/fl-records-tile.js');
const LABELS_SRC = read('shared/fl-labels.js');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 20); i++) await tick(); }
const text = (el) => (el ? el.textContent : '');
const click = (el) => el.dispatchEvent(new Event('click', { bubbles: true }));

const PAGE = '<section id="people"><div id="people-body"><div class="small muted">Loading your people…</div></div></section>';
const KIND_ROW = (over) => Object.assign({ kind: 'employee', gate: 'financials_sensitive', field_schema: {}, field_schema_unreadable: false, readable: true }, over || {});
const VOCAB = (rows) => ({ ok: true, status: 200, data: { source: 'table', kinds: rows } });
const VENDOR = { kind: 'vendor', gate: 'none', field_schema: {}, readable: true };

/* load(opts): people.js in a vm context with a fake flApi.callX and (unless opts.realTile) a fake FLRecordsTile.
   opts.authed (default true), opts.kinds -> the callX answer for /kinds (or a function that throws). */
function load(opts) {
  opts = opts || {};
  const doc = createDocument(PAGE);
  const calls = [], mounts = [];
  const win = { document: doc, console, setTimeout, clearTimeout, confirm: () => true, addEventListener() {} };
  win.window = win;
  win.flApi = {
    authed: () => opts.authed !== false,
    authExpired: () => false,
    callX: (m, p, b) => {
      calls.push({ m, p, b });
      if (p === '/api/admin-records/kinds') {
        if (typeof opts.kinds === 'function') return opts.kinds();
        return Promise.resolve(opts.kinds);
      }
      return Promise.resolve(opts.respond ? opts.respond(m, p, b) : { ok: false, status: 0, data: null });
    },
  };
  if (!opts.realTile) win.FLRecordsTile = { mount: (cfg) => { mounts.push(JSON.parse(JSON.stringify(cfg))); } };
  const ctx = vm.createContext(win);
  const run = (src, name) => vm.runInContext(src, ctx, { filename: name });
  if (opts.before) opts.before(win, run);
  run(PEOPLE_SRC, 'people.js');
  return { doc, win, calls, mounts, run, body: () => text(doc.getElementById('people-body')).trim() };
}

(async () => {
  const P = require(path.join(ROOT, PEOPLE_REL));     // the node side of the UMD wrapper

  section('1. start() and its five states');
  {
    const W = load({ authed: false, kinds: VOCAB([KIND_ROW()]) });
    await settle();
    eq(W.calls.length, 0, 'signed out: zero calls');
    eq(W.mounts.length, 0, 'signed out: nothing mounted');
    eq(W.body(), 'Loading your people…', 'signed out: the section is left for the page\'s own sign-in card');
  }
  {
    const W = load({ kinds: VOCAB([VENDOR]) });
    await settle();
    eq(W.calls.map((c) => c.m + ' ' + c.p), ['GET /api/admin-records/kinds'], 'not applied: only the /kinds call');
    eq(W.body(), 'People needs a database update that has not been applied yet, so nothing can be saved here. Nothing is lost.', 'not applied: its sentence');
    eq(W.mounts.length, 0, 'not applied: no mount');
  }
  {
    const legacy = { ok: true, status: 200, data: { source: 'legacy_fallback', detail: 'needs a database update', kinds: [{ kind: 'vendor', gate: 'none', readable: true }] } };
    const W = load({ kinds: legacy });
    await settle();
    ok(/database update that has not been applied yet/.test(W.body()) && W.mounts.length === 0, 'the pre-039 fallback list is also not applied');
  }
  {
    const W = load({ kinds: VOCAB([VENDOR, KIND_ROW({ readable: false })]) });
    await settle();
    eq(W.body(), 'People records are limited to people with financial access on this account. Ask the account owner.', 'locked: its sentence');
    eq(W.calls.filter((c) => /^\/api\/admin-records(\?|$)/.test(c.p)).length, 0, 'locked: no /api/admin-records list call');
    eq(W.calls.length, 1, 'locked: only the /kinds call');
    eq(W.mounts.length, 0, 'locked: no mount');
  }
  {
    const W = load({ kinds: VOCAB([VENDOR, KIND_ROW()]) });
    await settle();
    eq(W.mounts.length, 1, 'live: exactly one FLRecordsTile.mount');
    const cfg = W.mounts[0] || {};
    eq(cfg.rootId, 'people-body', 'live: mounted into #people-body');
    eq(cfg.kind, 'employee', 'live: kind employee');
    eq(W.calls.length, 1, 'live: people.js itself made only the /kinds call (the tile lists)');
  }
  {
    const W = load({ kinds: { ok: false, status: 404, data: { detail: 'Not Found' } } });
    await settle();
    eq(W.body(), 'People is not on this server yet, so nothing can be saved here.', '404: its own sentence');
    eq(W.mounts.length, 0, '404: no mount');
  }
  {
    const W = load({ kinds: { ok: false, status: 500, data: { detail: 'x' } } });
    await settle();
    eq(W.body(), 'Couldn’t check whether People is switched on. Reload in a moment.', '500: its own sentence');
    eq(W.mounts.length, 0, '500: no mount');
  }
  {
    const W = load({ kinds: () => Promise.reject(new Error('network')) });
    await settle();
    eq(W.body(), 'Couldn’t check whether People is switched on. Reload in a moment.', 'a failed call: the error sentence');
  }
  {
    const W = load({ kinds: VOCAB([KIND_ROW()]), before: (win) => { delete win.FLRecordsTile; } });
    await settle();
    ok(/Couldn’t check/.test(W.body()), 'live but no renderer on the page: an honest sentence, not a blank');
  }

  section('2. the People config');
  {
    const C = P.CONFIG;
    eq(C.kind, 'employee', 'kind');
    eq(C.rootId, 'people-body', 'rootId');
    eq(C.title, 'People', 'title');
    eq(C.labelLabel, 'Full name', 'the name box is the full name');
    eq(C.entityLink, true, 'the company that employs them');
    eq(C.retentionDefault, '7yr', 'kept 7 years');
    eq(C.fields.map((f) => f.key), ['title', 'employment_type', 'status', 'start_date', 'end_date', 'pay_type', 'pay_rate',
      'pay_schedule', 'phone', 'email', 'mailing_address', 'emergency_contact_name', 'emergency_contact_phone', 'ssn_last4'], 'the field keys in order');
    const by = {}; C.fields.forEach((f) => { by[f.key] = f; });
    eq(by.ssn_last4.digits, 4, 'ssn_last4 takes exactly 4 digits');
    eq(by.ssn_last4.why, 'the full Social Security number does not belong here', 'ssn_last4 says why');
    eq(by.start_date.type, 'date', 'start date is a date box');
    eq(by.end_date.type, 'date', 'end date is a date box');
    eq(by.pay_rate.type, 'number', 'pay rate is a number box');
    eq(by.mailing_address.type, 'textarea', 'the mailing address is a text area');
    eq(by.employment_type.options, ['Full-time', 'Part-time', 'Contractor'], 'employment type options');
    eq(by.status.options, ['Active', 'On leave', 'Ended'], 'status options');
    eq(by.pay_type.options, ['Hourly', 'Salary', 'Per job'], 'pay type options');
    eq(by.pay_schedule.options, ['Weekly', 'Every two weeks', 'Twice a month', 'Monthly'], 'pay schedule options');
    eq(C.fields.filter((f) => f.type === 'select').map((f) => f.key), ['employment_type', 'status', 'pay_type', 'pay_schedule'], 'exactly four selects');
    ['human staff', 'AI staff', 'last 4 digits', 'Anything blank stays unknown', 'nothing here pays anyone'].forEach((w) => {
      ok(C.blurb.indexOf(w) >= 0, 'the blurb says: ' + w);
    });
    const live = load({ kinds: VOCAB([KIND_ROW()]) });
    await settle();
    eq(live.mounts[0], JSON.parse(JSON.stringify(C)), 'the mounted config is CONFIG');
  }

  section('3. kindState is pure; esc');
  {
    const res = VOCAB([VENDOR, KIND_ROW()]);
    const before = JSON.stringify(res);
    eq(P.kindState(res), 'live', 'live');
    eq(P.kindState(res), 'live', 'same answer twice');
    eq(JSON.stringify(res), before, 'the answer is not changed');
    eq(P.kindState(VOCAB([KIND_ROW({ readable: false })])), 'locked', 'locked');
    eq(P.kindState(VOCAB([VENDOR])), 'not_applied', 'not applied');
    eq(P.kindState(VOCAB([])), 'not_applied', 'an empty list is not applied');
    eq(P.kindState({ ok: false, status: 404 }), 'not_on_server', '404');
    eq(P.kindState({ ok: false, status: 500 }), 'error', '500');
    eq(P.kindState({ ok: false, status: 401 }), 'error', '401');
    eq(P.kindState({ ok: true, status: 200, data: null }), 'error', 'a shapeless answer');
    eq(P.kindState(null), 'error', 'no answer');
    eq(P.kindState(undefined), 'error', 'undefined');
    eq(P.esc('<img src=x onerror="alert(1)"> & \'q\''), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;q&#39;', 'esc escapes all five characters');
    eq(P.esc(null), '', 'esc(null) is empty');
  }

  section('4. static scan of people.js');
  {
    ok(!/PUT/.test(PEOPLE_SRC), 'no PUT');
    ok(PEOPLE_SRC.indexOf('/api/me') < 0, 'never reads /api/me');
    ok(PEOPLE_SRC.indexOf('fl_area_hire') < 0, 'never touches fl_area_hire_* keys');
    ok(!/localStorage/.test(PEOPLE_SRC), 'never touches localStorage');
    ok(!/\son[a-z]+\s*=\s*["']/i.test(PEOPLE_SRC), 'no inline handlers');
    ok(!/innerHTML/.test(PEOPLE_SRC), 'no innerHTML: sentences go through textContent');
    ok(/textContent/.test(PEOPLE_SRC), 'uses textContent');
  }

  section('5. the real records tile with the People config');
  const AVERY = {
    id: 'p1', kind: 'employee', label: 'Avery Rivers', entity_code: 'RVG', retention: '7yr', notes: null,
    details: { title: 'Leasing agent', employment_type: 'Full-time', status: 'Active', start_date: '2025-03-01', pay_type: 'Hourly', pay_rate: 22, ssn_last4: '6789' },
  };
  function real(opts) {
    const created = [];
    const W = load({
      realTile: true,
      kinds: VOCAB([KIND_ROW()]),
      respond: opts.respond,
      before: (win, run) => {
        win.flRecords = {
          listX: (kind) => Promise.resolve({ ok: true, status: 200, data: JSON.parse(JSON.stringify(opts.records || [])) }),
          create: (payload) => { created.push(JSON.parse(JSON.stringify(payload))); return Promise.resolve(opts.create ? opts.create(payload) : null); },
          del: () => Promise.resolve(null),
        };
        win.flEntities = { list: () => Promise.resolve([{ code: 'RVG', name: 'Rivergate Holdings' }]) };
        win.flLinkedDocs = { mountStrip: (el, o) => { el.textContent = 'strip:' + o.target; return { reload() {} }; } };
        run(LABELS_SRC, 'fl-labels.js');
        run(TILE_SRC, 'fl-records-tile.js');
      },
    });
    W.created = created;
    return W;
  }
  const cards = (W) => Array.from(W.doc.querySelectorAll('#rec-list .rec-card'));
  {
    const W = real({ records: [Object.assign({}, AVERY, { label: '<img src=x onerror=alert(1)>' })] });
    await settle();
    eq(cards(W).length, 1, 'the tile draws the person');
    eq(W.doc.querySelectorAll('#people-body img').length, 0, 'a name of <img onerror> makes no image');
    ok(text(cards(W)[0]).indexOf('<img src=x onerror=alert(1)>') >= 0, 'it is shown as text');
    ok(/strip:admin_record:p1/.test(text(cards(W)[0])), 'the card carries the linked-documents strip for this record');
    ok(!!W.doc.querySelector('#people-body #rec-form [data-k="ssn_last4"]'), 'the add form has the SSN last-4 box inside #people-body');
  }
  {
    const MSG = 'People records keep only the last 4 digits of an SSN, tax ID or account number. Enter the last 4, never the full number.';
    const detail = "invalid details for kind 'employee' — title: " + MSG;
    const patches = [];
    const W = real({ records: [AVERY], respond: (m, p, b) => { if (m === 'PATCH') { patches.push({ p, b }); return { ok: false, status: 422, data: { detail } }; } return null; } });
    await settle();
    click(cards(W)[0].querySelector('.rec-edit-btn'));
    await settle();
    const titleBox = W.doc.querySelector('#rec-edit [data-k="title"]');
    ok(!!titleBox, 'the edit form opens');
    titleBox.value = '123-45-6789';
    click(W.doc.querySelector('#rec-edit .rec-esave'));
    await settle();
    eq(patches.length, 1, 'one PATCH was sent');
    eq(patches[0] && patches[0].b, { details: { title: '123-45-6789' } }, 'only the changed box');
    const fm = text(W.doc.getElementById('rec-efm-title'));
    ok(fm.indexOf('last 4 digits of an SSN') >= 0 && /Title or role/.test(fm), 'FL\'s full-SSN sentence is shown next to the title box (got ' + JSON.stringify(fm) + ')');
    ok(/Nothing was changed/.test(text(W.doc.getElementById('rec-emsg'))), 'it says nothing was changed');
    click(W.doc.querySelector('#rec-edit .rec-ecancel'));
    await settle();
    eq(cards(W).length, 1, 'the list still holds one person');
    ok(text(cards(W)[0]).indexOf('Leasing agent') >= 0 && text(cards(W)[0]).indexOf('123-45-6789') < 0, 'the card is as it was');
  }
  {
    const W = real({ records: [AVERY], create: () => null });     // FL refused the create (the tile gets no record back)
    await settle();
    W.doc.getElementById('rec-label').value = 'Blake Stone';
    W.doc.querySelector('#rec-form [data-k="title"]').value = '123-45-6789';
    click(W.doc.getElementById('rec-save'));
    await settle();
    eq(W.created.length, 1, 'the create was sent once');
    eq(cards(W).length, 1, 'a refused create adds nothing to the list');
    ok(/Save failed/.test(text(W.doc.getElementById('rec-msg'))), 'and says it failed');
  }

  section('6. the empty People list takes the access-checked path (fl-access.js is on the page)');
  {
    const html = read('layers/employees/artifact/index.html');
    const at = (f) => html.indexOf('shared/' + f + '?v=');
    ok(at('fl-access.js') > 0 && at('fl-access.js') < at('fl-records-tile.js'), 'the Employees page loads fl-access.js before fl-records-tile.js');
  }
  {
    let reads = 0;
    const W = load({
      realTile: true,
      kinds: VOCAB([KIND_ROW()]),
      before: (win, run) => {
        win.flRecords = { listX: () => Promise.resolve({ ok: true, status: 200, data: [] }), create: () => Promise.resolve(null), del: () => Promise.resolve(null) };
        win.flEntities = { list: () => Promise.resolve([]) };
        win.flLinkedDocs = { mountStrip: () => ({ reload() {} }) };
        win.flAccess = { read: () => { reads++; return Promise.resolve({ kind: 'none' }); } };
        run(LABELS_SRC, 'fl-labels.js');
        run(TILE_SRC, 'fl-records-tile.js');
      },
    });
    await settle();
    const empty = text(W.doc.querySelector('#rec-list .rec-empty'));
    ok(reads >= 1, 'the empty list asks fl-access what this person can see');
    ok(empty.indexOf("You don't have access to any companies yet.") >= 0 && empty.indexOf('Ask the owner of this account to give you access.') >= 0,
      'a person given no company sees the frozen no-access wording (got ' + JSON.stringify(empty) + ')');
    ok(empty.indexOf('let TARS gather them') < 0, 'and not the setup sentence');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
