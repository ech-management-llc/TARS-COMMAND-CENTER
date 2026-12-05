'use strict';
/* W2-28 — the Tenant Screening tile, run (not grepped). Plain node, no dependencies.
   Run:  node tests/w2_28_tenant_screening.test.js   (exit code 1 on failure)

   The tile's own script is lifted out of layers/tenant-screening/artifact/index.html and run in a vm
   context over tests/mini_dom.js, with a fake flApi that answers like the FL API and records every call.
   Made-up data only (the fictitious "Rivergate" set).

     1. The helpers: the escaper covers all five characters; counts by status; a withheld field says
        "withheld from you" and an empty one "—"; plain-English error sentences; the form -> body
        builders leave blanks out and refuse bad numbers.
     2. A row: hostile text is escaped; 'screening' and 'approved' are locked until consent is recorded;
        "Make lease" only for an approved applicant with no lease yet, and locked without consent (B1).
     3. The live screen: signed out shows the sign-in card and calls nothing; signed in it loads real
        counts, filters, moves a status, records consent, makes a draft lease, removes (only after the
        confirm), shows text leads honestly (or says they are not part of the account) and makes an
        applicant from one; a refused save is explained in plain words.
     4. The page: no sample applicants, no public-records sweep, no inline click handlers, Dean's name. */
// The consent date is the viewer's LOCAL date: pin a zone that is behind UTC (US Central) so the
// evening and early-morning cases below are real, whatever zone the machine running the test is in.
process.env.TZ = 'America/Chicago';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const PAGE = 'layers/tenant-screening/artifact/index.html';
const HTML = fs.readFileSync(path.join(ROOT, PAGE), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }

function inlineScript(marker) {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(HTML))) { if (m[1].indexOf(marker) >= 0) return m[1]; }
  throw new Error('no inline script with ' + marker);
}
const SRC = inlineScript('window.FLScreening =');
const BODY = HTML.slice(HTML.indexOf('<body>') + 6, HTML.indexOf('<script>'));

function load(api, extra) {
  const doc = createDocument(BODY);
  const win = Object.assign({ document: doc, console, setTimeout, clearTimeout, flApi: api,
                              confirm: () => true, encodeURIComponent }, extra || {});
  win.window = win;
  vm.runInContext(SRC, vm.createContext(win), { filename: 'tenant-screening' });
  return { win, doc, S: win.FLScreening };
}

// ── the fake FL API ──────────────────────────────────────────────────────────────────────
const T = '44444444-4444-4444-4444-444444444444';
const P1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const U1 = 'bbbbbbbb-0000-4000-8000-000000000001';
function fixtures() {
  return {
    props: [{ id: P1, address: '12 Rivergate Lane', entity_code: 'RIVERGATE_A' }],
    apps: [
      { id: 'a1', tenant_id: T, full_name: 'Avery Rivergate', status: 'applied', property_id: P1, unit_label: '2B',
        phone: '+1-555-0101', email: 'avery@example.test', income_monthly: 4200, pii_visible: true,
        consent_recorded: false, consent_signed_at: null, lease_id: null, details: null, applied_date: '2026-11-20' },
      { id: 'a2', tenant_id: T, full_name: 'Blake Rivergate', status: 'approved', property_id: P1, unit_label: null,
        phone: null, email: null, income_monthly: null, pii_visible: false, consent_recorded: true,
        consent_signed_at: '2026-11-21T12:00:00Z', lease_id: null, details: null },
      { id: 'a3', tenant_id: T, full_name: 'Casey Rivergate', status: 'leased', property_id: null, unit_label: null,
        phone: '+15550177', email: null, income_monthly: null, pii_visible: true, consent_recorded: true,
        consent_signed_at: '2026-11-01T12:00:00Z', lease_id: 'l9', details: { source: { kind: 'sms_lead', lead_id: 'lead-used' } } },
    ],
    leads: [{ id: 'lead-new', from_phone: '+15550188', body: 'is <b>2B</b> open?', created_at: '2026-12-01T09:00:00Z' },
            { id: 'lead-used', from_phone: '+15550177', body: 'hello', created_at: '2026-11-01T09:00:00Z' }],
    units: [{ id: U1, property_id: P1, label: '2B' }],
  };
}
function makeApi(over) {
  const fx = fixtures();
  const calls = [];
  const answers = Object.assign({
    'GET /api/properties': () => ({ ok: true, status: 200, data: fx.props }),
    'GET /api/applicants': () => ({ ok: true, status: 200, data: fx.apps }),
    'GET /api/sms/leads?status=new': () => ({ ok: true, status: 200, data: fx.leads }),
  }, over || {});
  const api = {
    signedIn: true,
    authed() { return this.signedIn; },
    authExpired() { return false; },
    async callX(method, p, body) {
      calls.push({ method, path: p, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
      const key = method + ' ' + p;
      if (answers[key]) return answers[key](body);
      for (const k of Object.keys(answers)) {
        if (k.endsWith('*') && key.startsWith(k.slice(0, -1))) return answers[k](body, p);
      }
      return { ok: false, status: 404, data: { detail: 'no fake for ' + key } };
    },
  };
  return { api, calls, fx };
}

(async function main() {
  // ── 1. helpers ─────────────────────────────────────────────────────────────────────────
  section('1. helpers');
  const { S } = load(makeApi().api);
  eq(S.esc('<a href="x">\'&'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;', 'esc escapes all five characters');
  eq(S.statusCounts([{ status: 'applied' }, { status: 'applied' }, { status: 'leased' }, { status: 'bogus' }]),
     { applied: 2, screening: 0, approved: 0, denied: 0, withdrawn: 0, leased: 1 }, 'counts by status, unknown ignored');
  eq(S.piiField({ pii_visible: false, phone: null }, 'phone'), { kind: 'withheld', text: 'withheld from you' }, 'withheld is not blank');
  eq(S.piiField({ pii_visible: true, phone: '' }, 'phone'), { kind: 'none', text: '—' }, 'empty shows a dash');
  eq(S.piiField({ pii_visible: true, income_monthly: 4200 }, 'income_monthly').text, '$4,200/mo', 'income as money');
  ok(S.errorText({ ok: false, status: 403, data: { detail: 'only the owner' } }).indexOf('Not allowed. only the owner') === 0, '403 sentence carries the server words');
  eq(S.errorText({ ok: false, status: 409, data: { detail: 'no consent on file' } }), 'no consent on file', '409 uses the server words');
  ok(S.errorText({ ok: false, status: 422, data: { detail: [{ loc: ['body', 'rent_amount'], msg: 'bad' }] } }).indexOf('rent_amount: bad') > 0, '422 list summarized by field');
  eq(S.errorText({ ok: false, status: 503, data: { error: 'database_update_needed' } }),
     'This feature needs a database update that has not been applied yet.', 'missing migration said plainly');
  ok(S.errorText({ ok: false, status: 0 }, false).indexOf('session expired') > 0, 'no session -> sign in again');
  ok(S.errorText({ ok: false, status: 0 }, true).indexOf('Could not reach') === 0, 'transport error -> unreachable');
  eq(S.createBody({ full_name: '  ' }).problem, 'Enter the applicant’s name.', 'name required');
  eq(S.createBody({ full_name: ' Avery ', property_id: '', unit_label: ' ', phone: '+1-555-0101', income_monthly: '$4,200' }).body,
     { full_name: 'Avery', phone: '+1-555-0101', income_monthly: 4200 }, 'blanks left out, income parsed');
  ok(!!S.createBody({ full_name: 'A', income_monthly: 'lots' }).problem, 'bad income refused before sending');
  eq(S.convertBody({ unit_id: U1, starts_on: '2027-01-01', rent_amount: '1,250', deposit_amount: '' }).body,
     { unit_id: U1, starts_on: '2027-01-01', rent_amount: 1250 }, 'convert body, blank deposit left out');
  ok(!!S.convertBody({ unit_id: U1, starts_on: '2027-01-01', rent_amount: '' }).problem, 'rent required');
  ok(!!S.convertBody({ unit_id: '', starts_on: '2027-01-01', rent_amount: '9' }).problem, 'unit required');
  const midMorning = new Date('2026-12-03T16:00:00Z');                      // 10 am Central, Dec 3
  eq(S.consentBody('2026-11-30', midMorning).body, { signed_at: '2026-11-30T18:00:00.000Z' }, 'an earlier day -> local noon of that day');
  eq(S.consentBody('2026-12-03', midMorning).body, { signed_at: '2026-12-03T16:00:00.000Z' }, 'signed today -> the current moment');
  ok(!!S.consentBody('2026-12-04', midMorning).problem, 'a day after today is refused before sending');
  ok(!!S.consentBody('2026-02-30', midMorning).problem, 'a date that does not exist is refused');
  ok(!!S.consentBody('').problem, 'consent date required');
  eq(Object.keys(S.leadIdsUsed(fixtures().apps)), ['lead-used'], 'leads already turned into applicants');

  // the clock near midnight UTC (C-1): 8 pm Central on Dec 3 is already Dec 4 in UTC, 5 am Central is
  // 11:00 UTC. The default date must be the local one, and saving it must never send a future time.
  {
    const evening = new Date('2026-12-04T02:00:00Z'), early = new Date('2026-12-03T11:00:00Z');
    eq(S.localDate(evening), '2026-12-03', 'evening: the local date, not the UTC one');
    eq(S.localDate(early), '2026-12-03', 'early morning: the local date');
    for (const now of [evening, early]) {
      const b = S.consentBody(S.localDate(now), now).body;
      ok(!!b && Date.parse(b.signed_at) <= now.getTime(), 'today at ' + now.toISOString() + ' is not in the future: ' + JSON.stringify(b));
    }
    const y = S.consentBody('2026-12-02', evening).body;
    ok(!!y && Date.parse(y.signed_at) < evening.getTime() && y.signed_at === '2026-12-02T18:00:00.000Z', 'yesterday keeps its own day');
    ok(!!S.consentBody('2026-12-04', evening).problem, 'the UTC date is tomorrow here and is refused');
  }

  // ── 2. a row ───────────────────────────────────────────────────────────────────────────
  section('2. a row');
  const hostile = { id: 'x"1', full_name: '<img src=x onerror=alert(1)>', status: 'applied', pii_visible: false,
                    consent_recorded: false, unit_label: '"><script>', property_id: null };
  const h = S.rowHtml(hostile, {});
  ok(h.indexOf('<img') < 0 && h.indexOf('&lt;img src=x onerror=alert(1)&gt;') > 0, 'name escaped');
  ok(h.indexOf('"><script>') < 0, 'unit label escaped');
  ok(h.indexOf('data-id="x&quot;1"') > 0, 'id escaped inside attributes');
  ok(h.indexOf('withheld from you') > 0, 'withheld PII says so');
  ok(/data-status="screening" disabled/.test(h), 'screening locked without consent');
  // B1: the server refuses approval and a lease without the consent too (409)
  ok(/data-status="approved" disabled/.test(h), 'approval locked without consent');
  ok(!/data-status="denied" disabled/.test(h) && !/data-status="withdrawn" disabled/.test(h), 'denied and withdrawn need no consent');
  const approvedNoConsent = S.rowHtml(Object.assign({}, fixtures().apps[1], { consent_recorded: false, consent_signed_at: null }), {});
  ok(/data-act="convert-open"[^>]*disabled/.test(approvedNoConsent), 'Make lease locked for an approved applicant without consent');
  ok(h.indexOf('Make lease') < 0, 'no lease button for an applied applicant');
  const withConsent = S.rowHtml(Object.assign({}, hostile, { consent_recorded: true, consent_signed_at: '2026-11-21T12:00:00Z' }), {});
  ok(!/data-status="screening" disabled/.test(withConsent) && withConsent.indexOf('SIGNED 2026-11-21') > 0, 'screening open once consent is on file');
  ok(!/data-status="approved" disabled/.test(withConsent), 'approval open once consent is on file');
  const approved = S.rowHtml(fixtures().apps[1], { [P1]: fixtures().props[0] });
  ok(approved.indexOf('data-act="convert-open"') > 0 && !/data-act="convert-open"[^>]*disabled/.test(approved), 'approved applicant with consent offers Make lease');
  const leased = S.rowHtml(fixtures().apps[2], {});
  ok(leased.indexOf('data-act="status"') < 0 && leased.indexOf('draft lease made') > 0, 'a leased applicant has no status moves');

  // ── 3. the live screen ─────────────────────────────────────────────────────────────────
  section('3. the live screen');
  {
    const m = makeApi(); m.api.signedIn = false;
    const { doc, S: S2 } = load(m.api);
    S2.mount({ document: doc, api: m.api }); await settle();
    ok(doc.getElementById('ts-auth').style.display !== 'none' && doc.getElementById('ts-live').style.display === 'none', 'signed out -> sign-in card');
    ok(doc.getElementById('ts-auth').textContent.indexOf('Sign in to the Command Center') >= 0, 'sign-in words');
    eq(m.calls.length, 0, 'signed out -> no API calls');
  }
  {
    const m = makeApi({
      'PATCH /api/applicants/a1': (b) => ({ ok: true, status: 200, data: Object.assign({}, fixtures().apps[0], b) }),
      'POST /api/applicants/a1/consent': () => ({ ok: true, status: 200, data: fixtures().apps[0] }),
      ['GET /api/units?property_id=' + P1]: () => ({ ok: true, status: 200, data: fixtures().units }),
      'POST /api/applicants/a2/convert': () => ({ ok: true, status: 201, data: { applicant: fixtures().apps[1] } }),
      'DELETE /api/applicants/a1': () => ({ ok: true, status: 204, data: {} }),
      'POST /api/applicants/from-lead/lead-new': () => ({ ok: true, status: 201, data: { full_name: 'Drew Rivergate' } }),
      'POST /api/applicants': () => ({ ok: false, status: 403, data: { detail: "these fields are principal-only and require the 'occupant_pii' clearance: ['phone']" } }),
    });
    let confirmAnswer = false;
    const { doc, S: S3 } = load(m.api);
    const live = S3.mount({ document: doc, api: m.api, confirm: () => confirmAnswer, now: () => new Date('2026-12-04T02:00:00Z') });
    await live.ready; await settle();
    eq(m.calls.slice(0, 3).map((c) => c.method + ' ' + c.path),
       ['GET /api/properties', 'GET /api/applicants', 'GET /api/sms/leads?status=new'], 'loads properties, applicants, leads');
    const kpis = doc.getElementById('ts-kpis').textContent;
    ok(/NEW1/.test(kpis.replace(/\s/g, '')) && /APPROVED1/.test(kpis.replace(/\s/g, '')) && /LEASED1/.test(kpis.replace(/\s/g, '')), 'KPIs are real counts: ' + kpis);
    const list = doc.getElementById('ts-list');
    eq(list.querySelectorAll('tr[data-row]').length, 3, 'three applicant rows');
    ok(list.textContent.indexOf('12 Rivergate Lane') >= 0, 'property address shown');
    ok(list.textContent.indexOf('withheld from you') >= 0, 'Blake\'s withheld contact says withheld');

    const filter = doc.getElementById('ts-filter');
    filter.value = 'approved'; filter.dispatchEvent(new Event('change', { bubbles: true }));
    eq(list.querySelectorAll('tr[data-row]').length, 1, 'filter shows only approved');
    filter.value = 'denied'; filter.dispatchEvent(new Event('change', { bubbles: true }));
    ok(list.textContent.indexOf('No applicants with the status') >= 0, 'empty filter says so');
    filter.value = ''; filter.dispatchEvent(new Event('change', { bubbles: true }));

    // status move (B1: a1 has no consent, so 'approved' is locked and its click sends nothing;
    // this used to click 'approved' on a1, which the server now refuses with a 409)
    let btn = doc.querySelector('tr[data-row="a1"] [data-act="status"][data-status="approved"]');
    ok(btn && btn.disabled, 'approval is locked for an applicant without consent');
    btn.click(); await settle();
    ok(!m.calls.some((c) => c.method === 'PATCH'), 'and a click on it sends nothing');
    btn = doc.querySelector('tr[data-row="a1"] [data-act="status"][data-status="withdrawn"]');
    btn.click(); await settle();
    const patch = m.calls.find((c) => c.method === 'PATCH');
    eq(patch && patch.body, { status: 'withdrawn' }, 'status button sends the status');
    ok(doc.getElementById('ts-msg').textContent.indexOf('Moved Avery Rivergate to Withdrawn') >= 0, 'status confirmation');

    // consent
    doc.querySelector('tr[data-row="a1"] [data-act="consent-open"]').click(); await settle();
    const dateIn = doc.querySelector('[data-inline="a1"] [data-field="consent-date"]');
    eq(dateIn && dateIn.value, '2026-12-03', 'consent date defaults to the local today (8 pm Central, already Dec 4 in UTC)');
    doc.querySelector('[data-inline="a1"] [data-act="consent-save"]').click(); await settle();
    const consentCall = m.calls.find((c) => c.path === '/api/applicants/a1/consent');
    eq(consentCall && consentCall.body, { signed_at: '2026-12-04T02:00:00.000Z' }, 'consent POST body is the current moment, never ahead of it');

    // convert
    doc.querySelector('tr[data-row="a2"] [data-act="convert-open"]').click(); await settle();
    ok(m.calls.some((c) => c.path === '/api/units?property_id=' + P1), 'units for the applicant\'s property');
    const box = doc.querySelector('[data-inline="a2"]');
    box.querySelector('[data-field="starts"]').value = '2027-01-01';
    box.querySelector('[data-field="rent"]').value = '1250';
    box.querySelector('[data-act="convert-save"]').click(); await settle();
    const conv = m.calls.find((c) => c.path === '/api/applicants/a2/convert');
    eq(conv && conv.body, { unit_id: U1, starts_on: '2027-01-01', rent_amount: 1250 }, 'convert POST body');
    ok(doc.getElementById('ts-msg').textContent.indexOf('Draft lease made for Blake Rivergate') >= 0, 'convert confirmation');

    // delete: refused confirm -> nothing; accepted -> DELETE
    doc.querySelector('tr[data-row="a1"] [data-act="delete"]').click(); await settle();
    ok(!m.calls.some((c) => c.method === 'DELETE'), 'no delete without the confirm');
    confirmAnswer = true;
    doc.querySelector('tr[data-row="a1"] [data-act="delete"]').click(); await settle();
    ok(m.calls.some((c) => c.method === 'DELETE' && c.path === '/api/applicants/a1'), 'delete after the confirm');

    // leads
    const leads = doc.getElementById('ts-leads');
    ok(leads.innerHTML.indexOf('<b>2B</b>') < 0 && leads.textContent.indexOf('is <b>2B</b> open?') >= 0, 'lead text escaped');
    ok(leads.querySelector('tr[data-lead="lead-used"]').textContent.indexOf('APPLICANT MADE') >= 0, 'used lead marked');
    doc.querySelector('tr[data-lead="lead-new"] [data-act="lead-open"]').click(); await settle();
    const lbox = doc.querySelector('[data-lead-inline="lead-new"]');
    lbox.querySelector('[data-act="lead-save"]').click(); await settle();
    ok(lbox.textContent.indexOf('Enter the applicant’s name.') >= 0, 'lead needs a name');
    lbox.querySelector('[data-field="lead-name"]').value = ' Drew Rivergate ';
    lbox.querySelector('[data-act="lead-save"]').click(); await settle();
    const fl = m.calls.find((c) => c.path === '/api/applicants/from-lead/lead-new');
    eq(fl && fl.body, { full_name: 'Drew Rivergate' }, 'from-lead POST body');

    // add: refused by the server -> plain words, form kept
    doc.getElementById('ts-f-name').value = 'Emery Rivergate';
    doc.getElementById('ts-f-phone').value = '+1-555-0199';
    doc.getElementById('ts-add').click(); await settle();
    const add = m.calls.find((c) => c.method === 'POST' && c.path === '/api/applicants');
    eq(add && add.body, { full_name: 'Emery Rivergate', phone: '+1-555-0199' }, 'add POST body');
    ok(doc.getElementById('ts-add-msg').textContent.indexOf('Not allowed.') === 0, 'refusal explained');
    eq(doc.getElementById('ts-f-name').value, 'Emery Rivergate', 'form kept after a refusal');
  }
  {
    const m = makeApi({ 'GET /api/sms/leads?status=new': () => ({ ok: false, status: 403, data: { detail: 'not entitled' } }) });
    const { doc, S: S4 } = load(m.api);
    await S4.mount({ document: doc, api: m.api }).ready; await settle();
    ok(doc.getElementById('ts-leads').textContent.indexOf('not part of this account yet') >= 0, 'leads 403 said plainly');
  }
  {
    const m = makeApi({ 'GET /api/applicants': () => ({ ok: false, status: 503, data: { error: 'database_update_needed' } }) });
    const { doc, S: S5 } = load(m.api);
    await S5.mount({ document: doc, api: m.api }).ready; await settle();
    ok(doc.getElementById('ts-list').textContent.indexOf('needs a database update') >= 0, 'a missing migration is said, not hidden');
    ok(!m.calls.some((c) => c.path.indexOf('/api/sms/leads') === 0), 'nothing more loads when the list failed');
  }
  {
    const m = makeApi({ 'GET /api/applicants': () => ({ ok: true, status: 200, data: [] }) });
    const { doc, S: S6 } = load(m.api);
    await S6.mount({ document: doc, api: m.api }).ready; await settle();
    ok(doc.getElementById('ts-list').textContent.indexOf('No applicants yet') >= 0, 'empty state in plain words');
    ok(/NEW0/.test(doc.getElementById('ts-kpis').textContent.replace(/\s/g, '')), 'zero counts are zero, not samples');
  }

  // ── 4. the page ────────────────────────────────────────────────────────────────────────
  section('4. the page');
  ok(HTML.indexOf('Reese') < 0, 'no Reese');
  ok(HTML.indexOf('Ask Dean') > 0, 'the banner names Dean');
  ok(!/K\. Alvarez|D\. Pham|Remington/.test(HTML), 'no sample applicants');
  ok(!/public-records|runPublic|ingest\.js|Public records/.test(HTML), 'public-records sweep hidden');
  ok(!/\sonclick=/.test(HTML), 'no inline click handlers');
  ok(!/runProvider/.test(HTML) && HTML.indexOf('NOT CONNECTED') > 0, 'provider shown as not connected, nothing runs');
  ok(HTML.indexOf('PREVIEW — sample data') < 0, 'no sample-data banner');
  ok(!/fetch\(/.test(SRC) && !/Authorization/.test(SRC) && !/localStorage/.test(SRC), 'only the shared client talks to the API');
  const learning = fs.readFileSync(path.join(ROOT, 'layers/tenant-screening/learning/EMPLOYEE.md'), 'utf8');
  ok(learning.indexOf('Reese') < 0 && learning.indexOf('# Dean') === 0, 'the employee file is Dean');

  console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: crashed: ' + (e && e.stack || e)); process.exit(1); });
