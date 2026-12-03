#!/usr/bin/env node
/* tests/w2_32_inbox.test.js — W2-32: the Inbox shows real mail and texts honestly. Plain node, no dependencies.
   Run:  node tests/w2_32_inbox.test.js      (exit 1 on any failure)

   The real tile page (layers/inbox/artifact/index.html) is drawn in tests/mini_dom.js and its own inline script runs in
   a vm window. The Foundation Layer API, the Google helper and the tile-state bridge are fakes answering from a script
   per case; every call the tile makes is recorded. Made-up data only (the fictitious "Rivergate" set; the phone
   numbers are not real numbers and are built at run time so no number sits in this public file).

     1. signed out          -> no API call at all; the honest empty state
     2. texts               -> unknown-number texts show with a TEXT pill (archived ones hidden); the owner marks one
                               seen / archives it through PATCH /api/sms/leads/{id}; a 403 says only the owner can,
                               and nothing changes on screen; no add-on (403) says Text-TARS is not active; a status
                               change keeps the reply and tour fields that were typed but not saved
     3. TD-173              -> a mailbox 403 says "limited to cleared principals", never "reload", never "connected, but"
     4. attachments         -> opening a mail message lists its attachments (GET /api/google/inbox/{id}); "File to
                               documents" posts {message_id, part_id}; an answer for a message the person has left is
                               not painted over the one they are reading; one over the upload limit offers no button
     5. tours               -> tourRequest validates and builds a calendar PROPOSAL (target fl, source inbox); the click
                               posts to /api/calendar/propose and says it waits for approval; a refusal books nothing;
                               nothing owner-only (the texter's number, the sender, the subject) is copied into it
     6. held drafts         -> Hold draft saves to the account (tile state) and says nothing was sent; device-only and
                               discard are honest; the drafts map keeps the newest 50; nothing can be held before the
                               saved drafts have loaded (a hold then would erase them)
     7. no sending, Quinn   -> every call is on an allow-list (no Gmail or Twilio send exists on this screen); no
                               dispatch switch; the employee is Quinn
     8. escaping            -> API text never becomes markup */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument, Event, CustomEvent, EventTarget } = require('./mini_dom');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const PAGE = 'layers/inbox/artifact/index.html';
const HTML = read(PAGE);

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const settle = async (n) => { for (let i = 0; i < (n || 12); i++) await new Promise((r) => setImmediate(r)); };

const ALL_CALLS = [];                             // every call any tile in this file made
const PHONE_A = '+1' + '555' + '0100' + '123';   // made up, assembled at run time
const PHONE_B = '+1' + '555' + '0100' + '456';

function bodyHtml() {
  const body = HTML.slice(HTML.indexOf('<body>') + 6, HTML.lastIndexOf('</body>'));
  return body.replace(/<script[\s\S]*?<\/script>/gi, '');
}
function tileScript() {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(HTML))) { if (m[1].indexOf('inboxApi') >= 0) return m[1]; }
  throw new Error('no tile script');
}
const SRC = tileScript();

/* One tile in one window. opts:
     signedIn  default true
     api       (method, path, body) -> { ok, status, data } | Promise of that (default 503)
     google    { status, importance, inbox } -> answers (default: not connected)
     save      (key, lsKey, value) -> answer for FLState.saveNow (default ok)
     drafts    the stored drafts value FLState.load answers with
     holdLoad  FLState.load does not answer until t.releaseLoad() (a slow connection) */
async function makeTile(opts) {
  opts = opts || {};
  const doc = createDocument(bodyHtml());
  const target = new EventTarget();
  const calls = [], saves = [];
  const signedIn = opts.signedIn !== false;
  const api = opts.api || (() => ({ ok: false, status: 503, data: null }));
  const g = opts.google || {};
  let releaseLoad = () => {};
  const loadGate = opts.holdLoad ? new Promise((res) => { releaseLoad = res; }) : Promise.resolve();
  const win = {
    document: doc, console, URL, Event, CustomEvent, Date, Promise, JSON, Math, String, Number, Array, Object, isNaN,
    setTimeout, clearTimeout, parent: null,
    addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
  };
  win.window = win; win.self = win;
  win.parent = win;                                     // top-level: flOpen posts nowhere
  doc._window = target;
  win.flApi = {
    authed: () => signedIn,
    callX(method, p, body) { ALL_CALLS.push(method + ' ' + p); calls.push({ method, path: p, body: body === undefined ? null : JSON.parse(JSON.stringify(body)) }); return Promise.resolve(api(method, p, body)); },
  };
  win.flGoogle = {
    status: () => Promise.resolve(g.status || { ok: true, status: 200, data: { connected: false } }),
    importance: () => Promise.resolve(g.importance || { ok: false, status: 404, data: null }),
    inbox: () => Promise.resolve(g.inbox || { ok: false, status: 503, data: null }),
    setImportance: () => Promise.resolve({ ok: true, status: 200, data: { vips: [], keywords: [], use_gmail_signals: true } }),
  };
  win.FLState = {
    load: () => loadGate.then(() => ({ value: opts.drafts || null, source: opts.drafts ? 'server' : 'none' })),
    saveNow: (key, lsKey, value) => { saves.push({ key, lsKey, value: JSON.parse(JSON.stringify(value)) }); return Promise.resolve(opts.save ? opts.save(key, lsKey, value) : { ok: true, status: 200 }); },
  };
  const ctx = vm.createContext(win);
  vm.runInContext(SRC, ctx, { filename: PAGE });
  const booted = vm.runInContext('bootInbox()', ctx);
  if (!opts.holdLoad) await booted;
  await settle();
  const $ = (id) => doc.getElementById(id);
  const run = (code) => vm.runInContext(code, ctx);
  return { doc, win, calls, saves, $, run, releaseLoad: () => releaseLoad(), text: (id) => ($(id) ? $(id).textContent : '') };
}
const rows = (t) => Array.from(t.doc.querySelectorAll('#msglist .msg[data-kind]'));

function lead(id, status, phone, body) {
  return { id, owner_user_id: 'o-1', from_phone: phone, body, status, meta: null, created_at: '2026-12-01T15:00:00Z' };
}
function leadsApi(leads, extra) {
  return function (method, p, body) {
    if (extra) { const r = extra(method, p, body); if (r) return r; }
    if (method === 'GET' && p === '/api/sms/leads') return { ok: true, status: 200, data: leads };
    return { ok: false, status: 503, data: null };
  };
}
const CONNECTED = { status: { ok: true, status: 200, data: { connected: true, google_email: 'desk@rivergate.test' } } };
function mail(id, subject) {
  return { id, thread_id: 't-' + id, from: 'Rivergate Lettings <desk@rivergate.test>', subject, snippet: 'see attached',
    date: 'Mon, 1 Dec 2026', unread: true, link: 'https://mail.google.com/mail/u/0/#all/' + id };
}

(async function main() {
  // ── 1. signed out ──────────────────────────────────────────────────
  section('1. signed out');
  {
    const t = await makeTile({ signedIn: false });
    eq(t.calls, [], 'no API call while signed out');
    ok(/No messages yet\./.test(t.text('msglist')), 'the list says there are no messages');
    ok(/not connected/.test(t.text('inbox-banner')), 'the banner says email is not connected');
  }

  // ── 2. texts from unknown numbers ──────────────────────────────────
  section('2. texts');
  {
    const leads = [lead('L1', 'new', PHONE_A, 'Is the 2-bed on Rivergate still open?'),
      lead('L2', 'archived', PHONE_B, 'old one'), lead('L3', 'seen', PHONE_B, 'thanks')];
    let patchAnswer = (p, body) => ({ ok: true, status: 200, data: Object.assign({}, leads[0], { status: body.status }) });
    const t = await makeTile({ api: leadsApi(leads, (m, p, b) => (m === 'PATCH' ? patchAnswer(p, b) : null)) });
    const r = rows(t);
    eq(r.map((x) => x.getAttribute('data-id')), ['L1', 'L3'], 'unarchived texts are listed; the archived one is hidden');
    ok(/TEXT/.test(r[0].textContent) && /NEW/.test(r[0].textContent), 'a new text carries the TEXT and NEW pills');
    ok(!/NEW/.test(r[1].textContent), 'a seen text has no NEW pill');
    ok(r[0].textContent.indexOf(PHONE_A) >= 0, 'the row names the number it came from');

    r[0].click(); await settle();
    ok(/Rivergate still open/.test(t.text('flow')), 'opening the text shows its message');
    ok(/never treated as commands/.test(t.text('flow')), 'it says a text is never a command');
    const seenBtn = t.doc.querySelector('[data-lead-action="seen"]');
    ok(!!seenBtn && !!t.doc.querySelector('[data-lead-action="archived"]'), 'Mark seen and Archive are offered');

    seenBtn.click(); await settle();
    const patch = t.calls.filter((c) => c.method === 'PATCH');
    eq(patch, [{ method: 'PATCH', path: '/api/sms/leads/L1', body: { status: 'seen' } }], 'Mark seen sends exactly one PATCH');
    ok(!/NEW/.test(rows(t)[0].textContent), 'the NEW pill is gone after the owner marks it seen');
    ok(/Marked seen\./.test(t.text('lead-msg')), 'and the screen says so');

    patchAnswer = () => ({ ok: false, status: 403, data: { detail: 'only the account owner can mark texts seen or archived' } });
    t.doc.querySelector('[data-lead-action="archived"]').click(); await settle();
    ok(/Only the account owner/.test(t.text('lead-msg')), 'a member refused by the server is told only the owner can');
    eq(rows(t).map((x) => x.getAttribute('data-id')), ['L1', 'L3'], 'a refused archive changes nothing on screen');
  }
  {
    const t = await makeTile({ api: leadsApi(leads2(), (m) => (m === 'PATCH' ? { ok: true, status: 200, data: { status: 'archived' } } : null)) });
    function leads2() { return [lead('L9', 'seen', PHONE_A, 'hello')]; }
    rows(t)[0].click(); await settle();
    t.$('draft-text').value = 'typed but not held yet';
    t.$('tour-where').value = '12 Rivergate Ln';
    t.doc.querySelector('[data-lead-action="archived"]').click(); await settle();
    eq(rows(t).length, 0, 'an archived text leaves the list');
    ok(!!t.doc.querySelector('[data-lead-action="new"]'), 'and the open text offers Bring back');
    ok(/Archived\./.test(t.text('lead-msg')), 'the screen says it was archived');
    eq([t.$('draft-text').value, t.$('tour-where').value], ['typed but not held yet', '12 Rivergate Ln'],
      'a status change keeps the reply and the tour place that were typed but not saved');
  }
  {
    const t = await makeTile({ api: (m, p) => (p === '/api/sms/leads' ? { ok: false, status: 403, data: { detail: "The 'text_tars' add-on is not active for this account." } } : { ok: false, status: 503 }) });
    ok(/once Text-TARS is active/.test(t.text('lead-note')), 'no add-on: the note says Text-TARS is not active');
    ok(/No messages yet\./.test(t.text('msglist')), 'and nothing made up is listed');
  }

  // ── 3. TD-173 ──────────────────────────────────────────────────────
  section('3. TD-173: a mailbox 403 is a clearance answer');
  {
    const t = await makeTile({ google: Object.assign({}, CONNECTED, { inbox: { ok: false, status: 403, data: { detail: 'the connected mailbox is limited to cleared principals' } } }),
      api: leadsApi([]) });
    const b = t.text('inbox-banner');
    ok(/limited to cleared principals/.test(b), 'the banner says the mailbox is limited to cleared principals');
    ok(!/[Rr]eload/.test(b) && !/connected, but/.test(b), 'it does not read as an outage or a reload problem');
    eq(rows(t).length, 0, 'no mail is listed');
  }
  {
    const t = await makeTile({ google: Object.assign({}, CONNECTED, { inbox: { ok: false, status: 502, data: null } }), api: leadsApi([]) });
    ok(/could not be shown \(502\)/.test(t.text('inbox-banner')) && /revoked/.test(t.text('inbox-banner')), 'a 502 still says Google may have revoked access');
  }

  // ── 4. attachments ─────────────────────────────────────────────────
  section('4. attachments and File to documents');
  {
    let fileAnswer = { ok: true, status: 201, data: { id: 'doc-1', kind: 'inbound_unclassified' } };
    const pending = {};
    const api = leadsApi([], (m, p, b) => {
      if (m === 'GET' && p === '/api/google/inbox/m1') {
        return { ok: true, status: 200, data: { google_email: 'desk@rivergate.test', message: Object.assign(mail('m1', 'Lease packet'), {
          attachments: [{ part_id: '1', filename: 'lease.pdf', mime_type: 'application/pdf', size: 2048, too_large: false, filed_document_id: null },
            { part_id: '2.1', filename: 'photo.png', mime_type: 'image/png', size: 512, too_large: false, filed_document_id: 'doc-0' },
            { part_id: '3', filename: 'walkthrough.mov', mime_type: 'video/quicktime', size: 30000000, too_large: true, filed_document_id: null }] }) } };
      }
      if (m === 'GET' && p === '/api/google/inbox/m2') return new Promise((res) => { pending.m2 = res; });
      if (m === 'GET' && p === '/api/google/inbox/m3') return { ok: false, status: 403, data: null };
      if (m === 'POST' && p === '/api/google/inbox/file-attachment') return fileAnswer;
      return null;
    });
    const t = await makeTile({ api, google: Object.assign({}, CONNECTED, { inbox: { ok: true, status: 200, data: { google_email: 'desk@rivergate.test', messages: [mail('m1', 'Lease packet'), mail('m2', 'Photos'), mail('m3', 'Statement')] } } }) });
    ok(/LIVE — Gmail connected/.test(t.text('inbox-banner')), 'a connected mailbox says LIVE');
    eq(rows(t).map((x) => x.getAttribute('data-id')), ['m1', 'm2', 'm3'], 'the live messages are listed');
    rows(t)[0].click(); await settle();
    ok(t.calls.some((c) => c.method === 'GET' && c.path === '/api/google/inbox/m1'), 'opening a message asks for its attachments');
    ok(/lease\.pdf/.test(t.text('att-list')) && /photo\.png/.test(t.text('att-list')), 'both attachments are listed');
    ok(/Filed — in Sensitive Documents/.test(t.text('att-list')), 'an attachment already filed says so');
    const btns = Array.from(t.doc.querySelectorAll('[data-file-part]'));
    eq(btns.map((b) => b.getAttribute('data-file-part')), ['1'], 'only the unfiled one under the limit offers File to documents');
    ok(/walkthrough\.mov/.test(t.text('att-list')) && /Too large to file/.test(t.text('att-list')), 'one over the upload limit says it is too large to file');

    btns[0].click(); await settle();
    const post = t.calls.filter((c) => c.method === 'POST');
    eq(post, [{ method: 'POST', path: '/api/google/inbox/file-attachment', body: { message_id: 'm1', part_id: '1' } }], 'File to documents posts the message and part');
    ok(/until Quinn reads it/.test(t.text('att-list')), 'the result says where it went and that Quinn sorts it');
    eq(t.doc.querySelectorAll('[data-file-part]').length, 0, 'the filed attachment no longer offers the button');

    // an answer for a message the person has already left is not painted
    rows(t)[1].click(); await settle();              // m2: its answer is held back
    rows(t)[2].click(); await settle();              // m3: refused
    ok(/limited to cleared principals/.test(t.text('att-list')), 'a refused attachment list says so in plain words');
    pending.m2({ ok: true, status: 200, data: { message: Object.assign(mail('m2', 'Photos'), { attachments: [{ part_id: '1', filename: 'stale.jpg', size: 1 }] }) } });
    await settle();
    ok(!/stale\.jpg/.test(t.text('flow')), 'the late m2 answer is not painted over m3');

    fileAnswer = { ok: false, status: 403, data: { detail: 'filing documents requires edit access (view is read-only)' } };
    rows(t)[0].click(); await settle();
    // m1's first attachment is filed now in this session's copy; refetch shows the server's list again
    const again = t.doc.querySelector('[data-file-part="1"]');
    ok(!!again, 'reopening shows the server list again');
    again.click(); await settle();
    ok(/needs edit access/.test(t.text('att-list')), 'a view-only filer is told filing needs edit access');
    ok(!!t.doc.querySelector('[data-file-part="1"]') && !t.doc.querySelector('[data-file-part="1"]').disabled, 'and the button is usable again');
  }

  // ── 5. tours ───────────────────────────────────────────────────────
  section('5. tour proposals');
  {
    const t = await makeTile({ signedIn: false });
    const NOW = Date.parse('2026-12-03T12:00:00Z');
    const tr = (f) => t.run('tourRequest(' + JSON.stringify(f) + ', ' + NOW + ')');
    eq(tr({ date: '', time: '10:00', minutes: 30 }).error, 'Pick a date and a time for the tour.', 'no date: asks for one');
    eq(tr({ date: '2026-13-45', time: '10:00', minutes: 30 }).error, 'That date or time is not valid.', 'an impossible date is refused');
    eq(tr({ date: '2026-12-01', time: '10:00', minutes: 30 }).error, 'Pick a time in the future.', 'a past time is refused');
    eq(tr({ date: '2026-12-10', time: '10:00', minutes: 20 }).error, 'Pick a tour length.', 'an odd length is refused');
    const good = tr({ date: '2026-12-10', time: '10:00', minutes: 45, place: ' Rivergate unit 2 ' }).body;
    eq([good.summary, good.source, good.target, good.location], ['Tour', 'inbox', 'fl', 'Rivergate unit 2'], 'a good request is a proposal to the FL calendar, called plainly Tour');
    eq(Date.parse(good.end_iso) - Date.parse(good.start_iso), 45 * 60000, 'end is start plus the length');
    eq(Date.parse(good.start_iso), new Date('2026-12-10T10:00:00').getTime(), 'the start is the local time picked');
    eq(good.description, 'Proposed from the Inbox.', 'the description says where it came from, and nothing else');
    const named = tr({ date: '2026-12-10', time: '10:00', minutes: 30, title: ' Rivergate 2-bed viewing ', note: ' bring keys ' }).body;
    eq([named.summary, named.description], ['Rivergate 2-bed viewing', 'Proposed from the Inbox. bring keys'], 'the name and note are what the person typed');
  }
  {
    let answer = { ok: true, status: 201, data: { id: 'p-1', status: 'pending' } };
    const t = await makeTile({ api: leadsApi([lead('L1', 'new', PHONE_A, 'can I see it Friday?')], (m, p) => (m === 'POST' && p === '/api/calendar/propose' ? answer : null)) });
    rows(t)[0].click(); await settle();
    t.$('tour-go').click(); await settle();
    ok(/Pick a date and a time/.test(t.text('tour-msg')), 'proposing with no time asks for one');
    eq(t.calls.filter((c) => c.method === 'POST').length, 0, 'and sends nothing');
    const future = new Date(Date.now() + 3 * 86400000);
    const ymd = future.getFullYear() + '-' + String(future.getMonth() + 1).padStart(2, '0') + '-' + String(future.getDate()).padStart(2, '0');
    t.$('tour-date').value = ymd; t.$('tour-time').value = '11:30'; t.$('tour-len').value = '30';
    t.$('tour-go').click(); await settle();
    const post = t.calls.filter((c) => c.method === 'POST');
    eq(post.length, 1, 'one proposal is posted');
    eq([post[0].path, post[0].body.target, post[0].body.source, post[0].body.summary], ['/api/calendar/propose', 'fl', 'inbox', 'Tour'], 'to the approval route');
    ok(JSON.stringify(post[0].body).indexOf(PHONE_A) < 0 && JSON.stringify(post[0].body).indexOf('Friday') < 0,
      'the number and message of the texter are not copied into the calendar (every member can read it)');
    ok(/waits for approval/.test(t.text('tour-msg')) && /nothing is booked/.test(t.text('tour-msg')), 'the screen says it waits for approval and nothing is booked');
    answer = { ok: false, status: 403, data: { detail: 'calendar actions require a tenant' } };
    t.$('tour-go').click(); await settle();
    ok(/cannot propose/.test(t.text('tour-msg')) && /Nothing was booked/.test(t.text('tour-msg')), 'a refusal says nothing was booked');
  }
  {
    const t = await makeTile({ api: leadsApi([], (m, p) => (m === 'POST' && p === '/api/calendar/propose' ? { ok: true, status: 201, data: { id: 'p-2' } } : null)),
      google: Object.assign({}, CONNECTED, { inbox: { ok: true, status: 200, data: { google_email: 'desk@rivergate.test', messages: [mail('m7', 'Wire instructions for closing')] } } }) });
    rows(t)[0].click(); await settle();
    const future = new Date(Date.now() + 3 * 86400000);
    t.$('tour-date').value = future.getFullYear() + '-' + String(future.getMonth() + 1).padStart(2, '0') + '-' + String(future.getDate()).padStart(2, '0');
    t.$('tour-time').value = '09:00';
    t.$('tour-go').click(); await settle();
    const post = t.calls.filter((c) => c.method === 'POST');
    eq(post.length, 1, 'a tour proposed from an email is posted once');
    const sent = JSON.stringify(post[0] && post[0].body);
    ok(sent.indexOf('Wire instructions') < 0 && sent.indexOf('Rivergate Lettings') < 0 && sent.indexOf('desk@rivergate.test') < 0,
      'the email subject and sender are not copied into the calendar');
  }

  // ── 6. held drafts ─────────────────────────────────────────────────
  section('6. held reply drafts');
  {
    let saveAnswer = { ok: true, status: 200 };
    const t = await makeTile({ api: leadsApi([lead('L1', 'new', PHONE_A, 'hi')]), save: () => saveAnswer,
      drafts: { drafts: { 'text:L1': { text: 'Thanks, we will call you.', updated_at: '2026-12-02T10:00:00Z' } } } });
    rows(t)[0].click(); await settle();
    eq(t.$('draft-text').value, 'Thanks, we will call you.', 'a held draft comes back from the account');
    t.$('draft-text').value = 'Yes, Friday works.';
    t.$('draft-hold').click(); await settle();
    eq(t.saves.length, 1, 'Hold draft saves once');
    eq([t.saves[0].key, t.saves[0].value.drafts['text:L1'].text], ['inbox_reply_drafts', 'Yes, Friday works.'], 'under the inbox drafts key, for this text');
    ok(/saved to your account\. Nothing was sent\./.test(t.text('draft-msg')), 'the screen says it is saved and nothing was sent');
    saveAnswer = { ok: false, status: 0, local: true };
    t.$('draft-hold').click(); await settle();
    ok(/on this device only/.test(t.text('draft-msg')), 'a save the account did not take says device only');
    saveAnswer = { ok: true, status: 200 };
    t.$('draft-clear').click(); await settle();
    ok(!('text:L1' in t.saves[t.saves.length - 1].value.drafts), 'Discard removes the draft');
    eq(t.$('draft-text').value, '', 'and clears the box');
    t.$('draft-hold').click(); await settle();
    ok(/Write something to hold/.test(t.text('draft-msg')), 'an empty draft is not held');
    const nCalls = t.calls.length;
    eq(t.calls.filter((c) => c.method !== 'GET').length, 0, 'holding drafts made no API write of its own beyond tile state');
    ok(nCalls > 0, '(the tile did read)');

    const many = {};
    for (let i = 0; i < 55; i++) many['mail:m' + i] = { text: 'd' + i, updated_at: '2026-11-' + String(10 + (i % 20)).padStart(2, '0') + 'T00:00:' + String(i).padStart(2, '0') + 'Z' };
    t.win.__many = many;
    const kept = t.run('holdDraft(__many, "text:new", "fresh", "2026-12-03T00:00:00Z")');
    eq(Object.keys(kept).length, 50, 'the drafts map keeps the newest 50');
    ok(kept['text:new'] && kept['text:new'].text === 'fresh', 'and the one just held is kept');
    eq(t.run('holdDraft({}, "k", "' + 'x'.repeat(10) + '", "t")').k.text.length, 10, 'a short draft is kept whole');
    eq(t.run('holdDraft({}, "k", "x".repeat(5000), "t")').k.text.length, 4000, 'a long draft is cut at 4000 characters');
  }
  {
    // a slow connection: the saved drafts have not answered when the person opens a text and holds a reply
    const stored = { drafts: { 'mail:old': { text: 'old reply', updated_at: '2026-12-01T00:00:00Z' },
      'text:L1': { text: 'already held', updated_at: '2026-12-02T00:00:00Z' } } };
    const t = await makeTile({ holdLoad: true, api: leadsApi([lead('L1', 'new', PHONE_A, 'hi')]), drafts: stored });
    rows(t)[0].click(); await settle();
    ok(t.$('draft-hold').disabled && t.$('draft-clear').disabled && t.$('draft-text').disabled, 'before the saved drafts load, the draft box is shut');
    ok(/Loading your held drafts/.test(t.text('draft-msg')), 'and says it is loading them');
    t.$('draft-text').value = 'new reply';
    t.$('draft-hold').click(); await settle();
    t.run('holdOrClear(false)'); t.run('holdOrClear(true)'); await settle();
    eq(t.saves.length, 0, 'nothing is saved before the saved drafts have loaded (it would erase them)');
    t.$('tour-where').value = 'Rivergate unit 4';
    t.releaseLoad(); await settle();
    ok(!t.$('draft-hold').disabled && !t.$('draft-text').disabled, 'once loaded, the draft box opens');
    eq(t.$('draft-text').value, 'already held', 'and shows the draft that was held for this text');
    eq(t.$('tour-where').value, 'Rivergate unit 4', 'opening the draft box leaves the tour fields alone');
    t.$('draft-text').value = 'new reply';
    t.$('draft-hold').click(); await settle();
    eq(t.saves.length, 1, 'now Hold draft saves');
    const saved = (t.saves[0] && t.saves[0].value.drafts) || {};
    eq([Object.keys(saved).sort(), saved['mail:old'] && saved['mail:old'].text, saved['text:L1'] && saved['text:L1'].text],
      [['mail:old', 'text:L1'], 'old reply', 'new reply'], 'the save keeps every draft already on the account');
    eq(Object.keys(t.run('DRAFTS')).sort(), ['mail:old', 'text:L1'], 'and the drafts in memory are the same map');
  }

  // ── 7. no sending; Quinn ───────────────────────────────────────────
  section('7. nothing on this screen sends; the employee is Quinn');
  {
    const ALLOWED = [/^GET \/api\/sms\/leads$/, /^PATCH \/api\/sms\/leads\/[^/]+$/, /^GET \/api\/google\/inbox\/[A-Za-z0-9_-]+$/,
      /^POST \/api\/google\/inbox\/file-attachment$/, /^POST \/api\/calendar\/propose$/];
    const paths = SRC.match(/'\/api\/[^']*'/g) || [];
    eq(paths.sort(), ["'/api/calendar/propose'", "'/api/google/inbox/'", "'/api/google/inbox/file-attachment'", "'/api/sms/leads'", "'/api/sms/leads/'"].sort(),
      'the tile calls only these routes (no send route exists here)');
    const off = ALL_CALLS.filter((k) => !ALLOWED.some((re) => re.test(k)));
    eq(off, [], 'every call the tile made in sections 1-6 is on the allow-list');
    ok(ALL_CALLS.length > 15, '(and there were calls to check: ' + ALL_CALLS.length + ')');
    ok(!/\bsend\w*\(|\/send\b|messages\/send|api\.twilio|gmail\.googleapis/i.test(SRC), 'no send call and no direct Gmail or Twilio address in the tile script');
    ok(!/data-mode=|fl_inbox_dispatch|setMode|Auto dispatch/.test(HTML), 'no dispatch mode switch');
    ok(!/onclick=/.test(HTML), 'no inline click handlers (data never rides an inline handler)');
    ok(!/Nadia/.test(HTML), 'the tile does not use the old employee name');
    const emp = read('layers/inbox/learning/EMPLOYEE.md');
    ok(/^# Quinn/.test(emp) && !/Nadia/.test(emp), 'EMPLOYEE.md names Quinn');
    ok(/Quinn/.test(HTML), 'the tile names Quinn where it hands work to her');
  }

  // ── 8. escaping ────────────────────────────────────────────────────
  section('8. API text never becomes markup');
  {
    const evil = '<img src=x onerror="alert(1)"><script>alert(2)</script>"\'&';
    const t = await makeTile({ api: leadsApi([lead('L"1', 'new', evil, evil)], (m, p) => (p.indexOf('/api/google/inbox/') === 0 ? { ok: true, status: 200, data: { message: Object.assign(mail('m1', evil), { attachments: [{ part_id: '1', filename: evil, mime_type: evil, size: 3 }] }) } } : null)),
      google: Object.assign({}, CONNECTED, { inbox: { ok: true, status: 200, data: { google_email: evil, messages: [Object.assign(mail('m1', evil), { from: evil, snippet: evil })] } } }) });
    const noTags = () => t.doc.querySelectorAll('img').length === 0 && t.doc.querySelectorAll('script').length === 0;
    ok(noTags(), 'the list draws no element from API text');
    ok(rows(t)[0].textContent.indexOf('<img') >= 0, 'the text is shown as text');
    rows(t)[0].click(); await settle();
    ok(noTags() && t.text('flow').indexOf('<script>') >= 0, 'the open text draws no element from API text');
    rows(t)[1].click(); await settle();
    ok(noTags() && t.text('att-list').indexOf('onerror') >= 0, 'the open message and its attachment names draw no element');
    ok(t.text('inbox-banner').indexOf('<img') >= 0, 'the mailbox address in the banner is text');
  }

  // the tile script parses as a whole (node --check cannot read an HTML page)
  try { new vm.Script(SRC, { filename: PAGE }); ok(true, 'tile script parses'); } catch (e) { ok(false, 'tile script parses: ' + e.message); }

  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: test crashed: ' + (e && e.stack || e)); process.exit(1); });
