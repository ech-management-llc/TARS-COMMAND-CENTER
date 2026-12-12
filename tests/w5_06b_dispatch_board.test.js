#!/usr/bin/env node
'use strict';
/* W5-06b (board half) — "Send to vendor" in the Maintenance drawer. Plain node, no dependencies, made-up data only
   (the "Rivergate" set; phone and email are masked fakes the server would send).
   Run:  node tests/w5_06b_dispatch_board.test.js   (exit code 1 on failure)

     1. A saved job with a vendor reads GET /api/work-orders/{id}/dispatch/preview through flApi.callX and shows the
        message, each channel with its masked destination or its reason. A job with no vendor reads nothing.
     2. Switched off (the shipped state): can_send false with the server's reason, a DISABLED button carrying that
        reason, the words "Switched off", and no POST can be made. A server without the route says so honestly.
     3. On: one button per available channel, a note box (max 300), a confirm step, and only then
        POST /api/work-orders/{id}/dispatch {channel, note, resend:false}. Cancel sends nothing.
     4. Answers: 202 'Sent to <masked>', 'Sent to the test number instead' when redirected, the job adopted from the
        answer; 409/422/429/503 print the server's detail; 502 'Not sent'; a 409 offers Send again (resend:true),
        but "already being sent" does not; no answer is not called sent.
     5. No recipient box anywhere; every value from the server is escaped (all five characters).
     6. The page's words: no "not built yet", the drawer has the section. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Element, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 14); i++) await tick(); }
const text = (el) => (el ? el.textContent : '');
const clone = (o) => JSON.parse(JSON.stringify(o));

const RAW = [];
const inner = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
Object.defineProperty(Element.prototype, 'innerHTML', {
  configurable: true,
  get() { return inner.get.call(this); },
  set(v) { RAW.push(String(v)); inner.set.call(this, v); },
});

const HTML = read('layers/maintenance/artifact/index.html');
const BODY = /<body>([\s\S]*?)<script/.exec(HTML)[1];
const OFF_REASON = 'work order dispatch is not turned on yet';

function preview(over) {
  return Object.assign({
    work_order_id: 'w1', vendor: { id: 'v1', name: 'Rivergate Plumbing' },
    message: 'Rivergate Holdings: new job at 12 Rivergate Ln. Leaking trap. Reply to confirm.',
    channels: {
      sms: { available: false, to: null, reason: 'this vendor has not agreed to texts' },
      email: { available: false, to: 'o***@example.test', reason: 'email sending is not turned on yet' },
    },
    switches: { wo_dispatch_enabled: false, sms_outbound_enabled: false, mail_send_enabled: false },
    can_send: false, reason: OFF_REASON,
  }, over || {});
}
const ON = () => preview({
  channels: {
    sms: { available: true, to: '***-***-0142', reason: null },
    email: { available: false, to: null, reason: 'this vendor has no email on file' },
  },
  switches: { wo_dispatch_enabled: true, sms_outbound_enabled: true, mail_send_enabled: false },
  can_send: true, reason: null,
});

const WOS = [
  { id: 'w1', status: 'open', priority: 'med', vendor_id: 'v1', created_at: new Date().toISOString(), details: { summary: 'Leaking trap' } },
  { id: 'w2', status: 'open', priority: 'low', vendor_id: null, created_at: new Date().toISOString(), details: { summary: 'Fence paint' } },
];

/* opts.preview: {status, data} for the preview GET; opts.post: fn(body) -> {status, data} */
function world(opts) {
  opts = opts || {};
  const doc = createDocument(BODY);
  const calls = [];
  const db = { wos: clone(opts.wos || WOS) };
  const answer = (status, data) => Promise.resolve({ ok: status >= 200 && status < 300, status, data });
  const win = {
    document: doc, console, URL, setTimeout, clearTimeout,
    location: { origin: 'https://board.example.test', href: 'https://board.example.test/layers/maintenance/artifact/index.html' },
    confirm: () => true, open() {}, addEventListener() {},
  };
  win.window = win;
  win.parent = { postMessage() {} };
  win.flApi = {
    authed: () => true, authExpired: () => false,
    callX: (method, url, body) => {
      calls.push({ method, url, body: body === undefined ? undefined : clone(body) });
      if (method === 'GET' && url === '/api/work-orders') return answer(200, clone(db.wos));   // the board's copy, never the server's own
      if (method === 'GET' && url === '/api/reno-projects') return answer(200, []);
      if (method === 'GET' && url.indexOf('/api/payables?') === 0) return answer(200, []);
      if (method === 'GET' && /\/dispatch\/preview$/.test(url)) {
        const p = opts.preview === 0 ? 0 : (opts.preview || { status: 200, data: preview() });
        if (p === 0) return Promise.resolve({ ok: false, status: 0, data: null });
        return answer(p.status, clone(p.data));
      }
      if (method === 'POST' && /\/dispatch$/.test(url)) {
        const a = opts.post ? opts.post(body, db) : { status: 503, data: { detail: OFF_REASON } };
        if (a === 0) return Promise.resolve({ ok: false, status: 0, data: null });
        return answer(a.status, clone(a.data));
      }
      if (method === 'GET' && /^\/api\/work-orders\/[^/?]+$/.test(url)) {
        const id = decodeURIComponent(url.split('/').pop());
        if (opts.getRow) {
          const g = opts.getRow(id, db);
          if (g === 0) return Promise.resolve({ ok: false, status: 0, data: null });
          if (g) return answer(g.status, clone(g.data));
        }
        const w = db.wos.find((x) => x.id === id);
        return w ? answer(200, clone(w)) : answer(404, { detail: 'work order not found' });
      }
      if (method === 'PATCH' && url.indexOf('/api/work-orders/') === 0) {
        const id = decodeURIComponent(url.split('/').pop());
        const w = db.wos.find((x) => x.id === id); Object.assign(w, body); return answer(200, clone(w));
      }
      return answer(404, { detail: 'Not Found' });
    },
  };
  win.flProperties = { list: () => Promise.resolve([]) };
  win.flEntities = { list: () => Promise.resolve([]) };
  win.flRecords = { listX: () => answer(200, [{ id: 'v1', label: 'Rivergate Plumbing', details: {} }, { id: 'v2', label: 'Elm Street Electric', details: {} }]) };
  win.flDocuments = { list: () => answer(200, []) };
  const ctx = vm.createContext(win);
  vm.runInContext(read('shared/fl-labels.js'), ctx, { filename: 'fl-labels.js' });
  vm.runInContext(read('layers/maintenance/artifact/wo-logic.js'), ctx, { filename: 'wo-logic.js' });
  vm.runInContext(read('layers/maintenance/artifact/maintenance.js'), ctx, { filename: 'maintenance.js' });
  return { doc, win, M: win.FLMaint, calls, db, $: (id) => doc.getElementById(id) };
}
const posts = (W) => W.calls.filter((c) => c.method === 'POST' && /\/dispatch$/.test(c.url));
const box = (W) => W.$('wo-ed-dispatch');

(async function main() {
  section('1. the preview');
  {
    const W = world();
    await W.M.ready; await settle();
    await W.M.openDrawer('w1'); await settle();
    const g = W.calls.filter((c) => /\/dispatch\/preview$/.test(c.url));
    eq(g.map((c) => [c.method, c.url]), [['GET', '/api/work-orders/w1/dispatch/preview']], 'the preview is read once, through flApi.callX, for the saved job');
    const t = text(box(W));
    ok(t.indexOf('Leaking trap. Reply to confirm.') >= 0, 'the message is shown');
    ok(t.indexOf('Rivergate Plumbing') >= 0, 'the vendor saved on the job is named');
    ok(t.indexOf('o***@example.test') >= 0, 'the email destination is shown masked, as the server sent it');
    ok(/This vendor has not agreed to texts\./.test(t) && /Email sending is not turned on yet\./.test(t), 'each channel says why it cannot send');
    // RC-3: the text row's phone may be on file without the vendor's agreement to texts; that is not "no address"
    const smsRow = W.doc.querySelector('[data-disp-channel="sms"]');
    ok(text(smsRow).indexOf('no address on file') < 0 && /This vendor has not agreed to texts\./.test(text(smsRow)),
      'a vendor who has not agreed to texts is not called "no address on file": ' + text(smsRow));
    const WN = world({ preview: { status: 200, data: ON() } });
    await WN.M.ready; await settle();
    await WN.M.openDrawer('w1'); await settle();
    const emRow = WN.doc.querySelector('[data-disp-channel="email"]');
    ok(/no address on file/.test(text(emRow)) && /This vendor has no email on file\./.test(text(emRow)),
      'a channel with truly no address on file says so instead of a blank: ' + text(emRow));

    const W2 = world();
    await W2.M.ready; await settle();
    await W2.M.openDrawer('w2'); await settle();
    eq(W2.calls.filter((c) => /dispatch/.test(c.url)).length, 0, 'a job with no saved vendor reads no preview');
    ok(/No vendor is saved on this job/.test(text(box(W2))), 'and says to pick and save a vendor first');
  }

  section('2. switched off, the shipped state');
  {
    const W = world();
    await W.M.ready; await settle();
    await W.M.openDrawer('w1'); await settle();
    const b = W.$('wo-disp-blocked');
    ok(!!b && b.disabled, 'the Send button is there and disabled');
    eq(b && b.getAttribute('title'), 'Work order dispatch is not turned on yet.', 'the disabled button carries the server\'s reason');
    const t = text(box(W));
    ok(/Switched off/.test(t) && /Work order dispatch is not turned on yet\./.test(t) && /Nothing is sent from here until the owner turns it on/.test(t),
      'the off state is said in plain words: ' + t);
    ok(!W.doc.querySelector('[data-disp-send]') && !W.doc.querySelector('#wo-disp-note'), 'no channel button and no note box while it cannot send');
    if (b) b.click();
    await settle();
    eq(posts(W).length, 0, 'nothing is posted while it is off');

    // a server that has the route but refuses a send because the switch went off between the preview and the press
    const W3 = world({ preview: { status: 200, data: ON() } });
    await W3.M.ready; await settle();
    await W3.M.openDrawer('w1'); await settle();
    W3.doc.querySelector('[data-disp-send="sms"]').click(); await settle();
    W3.doc.querySelector('[data-disp-yes]').click(); await settle();
    ok(/Work order dispatch is not turned on yet\. Nothing was sent\./.test(text(W3.$('wo-disp-msg'))), 'a 503 off answer prints the server\'s words and "Nothing was sent"');
    ok(!/Sent to/.test(text(W3.$('wo-disp-msg'))), 'and never claims a send');

    const N = world({ preview: { status: 404, data: { detail: 'Not Found' } } });
    await N.M.ready; await settle();
    await N.M.openDrawer('w1'); await settle();
    ok(/not on this server yet/.test(text(box(N))), 'a server without the route: "not on this server yet"');
    ok(!N.doc.querySelector('[data-disp-send]'), 'and no button to send');
    const G = world({ preview: { status: 404, data: { detail: 'work order not found' } } });
    await G.M.ready; await settle();
    await G.M.openDrawer('w1'); await settle();
    ok(/Work order not found\./.test(text(box(G))), 'a real 404 prints the server\'s words, not "not on this server"');
    const U = world({ preview: { status: 503, data: { detail: 'this needs a database update that has not been applied yet' } } });
    await U.M.ready; await settle();
    await U.M.openDrawer('w1'); await settle();
    ok(/database update/.test(text(box(U))), 'a 503 on the preview prints the server\'s words');
    const Z = world({ preview: 0 });
    await Z.M.ready; await settle();
    await Z.M.openDrawer('w1'); await settle();
    ok(/did not answer/.test(text(box(Z))), 'no answer to the preview says so');
  }

  section('3. on: choose, note, confirm, send');
  {
    let sent = null;
    const W = world({
      preview: { status: 200, data: ON() },
      post: (b) => { sent = b; return { status: 202, data: { status: 'sent', send_id: 's1', channel: 'sms', to: '***-***-0142', recorded: true,
        work_order: Object.assign({}, WOS[0], { status: 'awaiting_vendor', details: { summary: 'Leaking trap', dispatches: [{ at: '2026-12-12T10:00:00+00:00', channel: 'sms', to_masked: '***-***-0142', redirected: false }] } }) } }; },
    });
    await W.M.ready; await settle();
    await W.M.openDrawer('w1'); await settle();
    ok(!!W.doc.querySelector('[data-disp-send="sms"]'), 'the text button is offered (available)');
    ok(!W.doc.querySelector('[data-disp-send="email"]'), 'the email button is not offered (unavailable)');
    const note = W.$('wo-disp-note');
    eq(note && note.getAttribute('maxlength'), '300', 'the note box takes 300 characters at most');
    note.value = 'Gate code is at the office';
    W.doc.querySelector('[data-disp-send="sms"]').click(); await settle();
    eq(posts(W).length, 0, 'choosing a channel sends nothing yet');
    ok(/Send this job by text to \*\*\*-\*\*\*-0142\?/.test(text(box(W))) && /Gate code is at the office/.test(text(box(W))), 'the confirm step names the masked destination and the note');
    W.doc.querySelector('[data-disp-cancel]').click(); await settle();
    eq(posts(W).length, 0, 'Cancel sends nothing');
    ok(/Not sent\./.test(text(W.$('wo-disp-msg'))), 'and says so');
    W.doc.querySelector('[data-disp-send="sms"]').click(); await settle();
    W.doc.querySelector('[data-disp-yes]').click(); await settle();
    eq(posts(W).map((c) => [c.url, c.body]), [['/api/work-orders/w1/dispatch', { channel: 'sms', note: 'Gate code is at the office', resend: false }]],
      'one POST with {channel, note, resend:false}');
    eq(sent, { channel: 'sms', note: 'Gate code is at the office', resend: false }, 'the server got exactly that body');
    ok(/✓ Sent to \*\*\*-\*\*\*-0142\./.test(text(W.$('wo-disp-msg'))), '202 says "Sent to <masked>"');
    eq(W.M.state.wos.find((x) => x.id === 'w1').status, 'awaiting_vendor', 'the job is adopted from the answer (now Waiting on vendor)');
    eq(W.$('ed_status') && W.$('ed_status').value, 'awaiting_vendor', 'and the drawer follows it, so a later save does not send the old status back');
    ok(/Sent before: Text 2026-12-12 10:00 to \*\*\*-\*\*\*-0142/.test(text(box(W))), 'the job\'s history shows the send, masked');
    eq(W.calls.filter((c) => /\/dispatch\/preview$/.test(c.url)).length, 2, 'the preview is read again after the send');

    // a blank note is sent as null
    const B = world({ preview: { status: 200, data: ON() }, post: () => ({ status: 202, data: { status: 'redirected', to: '***-***-0142', recorded: true } }) });
    await B.M.ready; await settle();
    await B.M.openDrawer('w1'); await settle();
    B.doc.querySelector('[data-disp-send="sms"]').click(); await settle();
    B.doc.querySelector('[data-disp-yes]').click(); await settle();
    eq(posts(B)[0].body, { channel: 'sms', note: null, resend: false }, 'a blank note is sent as null');
    ok(/Sent to the test number instead\./.test(text(B.$('wo-disp-msg'))) && !/Sent to \*/.test(text(B.$('wo-disp-msg'))), 'redirected: "Sent to the test number instead"');

    // a note over 300 characters (pasted past the box) is refused in the browser
    const L = world({ preview: { status: 200, data: ON() } });
    await L.M.ready; await settle();
    await L.M.openDrawer('w1'); await settle();
    L.$('wo-disp-note').value = 'x'.repeat(301);
    L.doc.querySelector('[data-disp-send="sms"]').click(); await settle();
    ok(!L.doc.querySelector('[data-disp-yes]') && /301 characters; 300 at most\. Nothing was sent\./.test(text(L.$('wo-disp-msg'))), 'a 301-character note is refused before the confirm');
    eq(posts(L).length, 0, 'and nothing is posted');
  }

  section('4. the server\'s other answers');
  async function pressWith(ans, resendClick) {
    const W = world({ preview: { status: 200, data: ON() }, post: (b) => (typeof ans === 'function' ? ans(b) : ans) });
    await W.M.ready; await settle();
    await W.M.openDrawer('w1'); await settle();
    W.doc.querySelector('[data-disp-send="sms"]').click(); await settle();
    W.doc.querySelector('[data-disp-yes]').click(); await settle();
    return W;
  }
  {
    const RECENT = 'this vendor was already sent this job on that channel in the last 10 minutes';
    let n = 0;
    const W = await pressWith((b) => (++n === 1 ? { status: 409, data: { detail: RECENT } } : { status: 202, data: { status: 'sent', to: '***-***-0142', recorded: true } }));
    ok(/This vendor was already sent this job on that channel in the last 10 minutes\./.test(text(W.$('wo-disp-msg'))), '409 prints the server\'s detail');
    const again = W.doc.querySelector('[data-disp-again="sms"]');
    ok(!!again, 'a 409 inside 10 minutes offers Send again');
    again.click(); await settle();
    ok(/Send again this job by text/.test(text(box(W))), 'Send again has its own confirm step');
    W.doc.querySelector('[data-disp-yes]').click(); await settle();
    eq(posts(W).map((c) => c.body.resend), [false, true], 'Send again posts resend:true');
    ok(/✓ Sent to/.test(text(W.$('wo-disp-msg'))) && !W.doc.querySelector('[data-disp-again]'), 'after a send, Send again is put away');

    const F = await pressWith({ status: 409, data: { detail: 'this text is already being sent; nothing new was sent' } });
    ok(/already being sent/.test(text(F.$('wo-disp-msg'))) && !F.doc.querySelector('[data-disp-again]'), '"already being sent" offers no Send again');

    for (const [st, detail] of [[422, 'this vendor has not agreed to texts'], [429, 'too many texts in the last hour'], [503, 'text sending is not turned on yet']]) {
      const X = await pressWith({ status: st, data: { detail } });
      const m = text(X.$('wo-disp-msg'));
      ok(m.indexOf(detail.charAt(0).toUpperCase() + detail.slice(1)) >= 0 && /Nothing was sent\./.test(m), st + ' prints the server\'s detail: ' + m);
      ok(!/Sent to/.test(m), st + ' never claims a send');
    }
    const E = await pressWith({ status: 502, data: { detail: 'the message could not be sent; nothing was recorded as sent' } });
    ok(/^Not sent\./.test(text(E.$('wo-disp-msg'))), '502 says "Not sent": ' + text(E.$('wo-disp-msg')));
    const Q = await pressWith({ status: 502, data: { detail: 'the text may or may not have gone out; check with the vendor before sending again (Send again sends a new copy). Nothing was recorded as sent' } });
    ok(/may or may not have gone out/.test(text(Q.$('wo-disp-msg'))) && !/^Not sent/.test(text(Q.$('wo-disp-msg'))), 'an unknown outcome is not called "Not sent"');
    ok(!!Q.doc.querySelector('[data-disp-again]'), 'and offers Send again after checking');
    const Z = await pressWith(0);
    ok(/not known whether the message went out/.test(text(Z.$('wo-disp-msg'))), 'no answer is never called sent or not sent');
    const D = await pressWith({ status: 404, data: { detail: 'Not Found' } });
    ok(/not on this server yet\. Nothing was sent\./.test(text(D.$('wo-disp-msg'))), 'a missing route on POST says so');
  }

  section('5. no recipient box; everything escaped');
  {
    const EVIL = '<img src=x onerror="alert(1)">\'&';
    const P = ON();
    P.message = EVIL; P.vendor.name = EVIL; P.channels.sms.to = EVIL; P.channels.email.reason = EVIL;
    RAW.length = 0;
    const W = world({ preview: { status: 200, data: P }, post: () => ({ status: 409, data: { detail: EVIL } }) });
    await W.M.ready; await settle();
    await W.M.openDrawer('w1'); await settle();
    W.$('wo-disp-note').value = EVIL;
    W.doc.querySelector('[data-disp-send="sms"]').click(); await settle();
    W.doc.querySelector('[data-disp-yes]').click(); await settle();
    const all = RAW.join('\n');
    ok(all.indexOf('<img') < 0 && all.indexOf('onerror="') < 0, 'no hostile markup reaches the page');
    ok(all.indexOf('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;&amp;') >= 0, 'the value is escaped, all five characters');
    ok(!W.doc.querySelector('img'), 'no element was created from the data');
    const inputs = box(W).querySelectorAll('input');
    eq(inputs.length, 0, 'the Send-to-vendor section has no input box (no recipient field)');
    const src = read('layers/maintenance/artifact/maintenance.js');
    ok(!/\bto\s*:\s*val\(|recipient\s*:/.test(src), 'the POST body never carries a recipient');
    ok(!/\son[a-z]+=/i.test(src.replace(/\/\*[\s\S]*?\*\//g, '')), 'no inline event handler in the script\'s markup');
    ok(!/\/api\/me\b/.test(src), 'the screen never asks GET /api/me who may send');
  }

  section('4b. which 409s offer Send again (RC-1 / RB-2)');
  {
    const AGAIN = [
      ['UNCLEAR', 'the last try on this channel may have gone through; check with the vendor, then use Send again if it still needs to go'],
      ['ALREADY_SENT', "this text already went out earlier under the job's last number, so it was not sent again; use Send again to send a new copy"],
      ['email duplicate', 'This email was already sent, so it was not sent again.'],
      ['email duplicate unclear', 'An earlier try of this email may have gone through, so it was not sent again.'],
      // NEW-1: a stale pending email holder comes back as a held key with the mailer's wording
      ['email stale pending (held key)', 'This email is being sent right now, so it was not sent again.'],
    ];
    for (const [name, detail] of AGAIN) {
      const W = await pressWith({ status: 409, data: { detail } });
      ok(!!W.doc.querySelector('[data-disp-again="sms"]'), name + ': Send again is offered');
      ok(/Use Send again only if it still needs to go\./.test(text(W.$('wo-disp-msg'))), name + ': with the warning');
    }
    const NEVER = [
      ['opted out', 'That phone has opted out of texts (it replied STOP). Only the texter can opt back in, by replying START.'],
      ['no Twilio (route)', 'texting is not set up for this account yet'],
      ['no Twilio (sender)', 'Twilio is not set up for this account yet.'],
      ['not registered', 'That phone is no longer a registered team phone of this account.'],
    ];
    for (const [name, detail] of NEVER) {
      const W = await pressWith({ status: 409, data: { detail } });
      const m = text(W.$('wo-disp-msg'));
      ok(!W.doc.querySelector('[data-disp-again]'), name + ': no Send again (a resend is refused the same way)');
      ok(/Nothing was sent\./.test(m) && !/Use Send again/.test(m), name + ': says plainly that nothing was sent: ' + m);
    }
    const F = await pressWith({ status: 409, data: { detail: 'this text is already being sent; nothing new was sent' } });
    ok(!/Nothing was sent\./.test(text(F.$('wo-disp-msg'))), 'in flight: not told "Nothing was sent" (one may be going out)');
    const FM = await pressWith({ status: 409, data: { detail: 'this email is already being sent; nothing new was sent' } });
    ok(!FM.doc.querySelector('[data-disp-again]') && !/Nothing was sent\./.test(text(FM.$('wo-disp-msg'))),
      'email in flight (MAIL_IN_FLIGHT): no Send again, not told "Nothing was sent"');
    // a machine flag from the server wins over the words
    const M1 = await pressWith({ status: 409, data: { detail: { message: 'already sent in the last 10 minutes', resendable: false } } });
    ok(!M1.doc.querySelector('[data-disp-again]') && /Already sent in the last 10 minutes\. Nothing was sent\./.test(text(M1.$('wo-disp-msg'))),
      'resendable:false: no Send again, the message is printed: ' + text(M1.$('wo-disp-msg')));
    const M2 = await pressWith({ status: 409, data: { detail: { message: 'held', resendable: true } } });
    ok(!!M2.doc.querySelector('[data-disp-again="sms"]'), 'resendable:true: Send again is offered');
  }

  section('4c. a new vendor starts clean (RC-2 / RB-3)');
  {
    const RECENT = 'this vendor was already sent this job on that channel in the last 10 minutes';
    const W = await pressWith({ status: 409, data: { detail: RECENT } });
    ok(!!W.doc.querySelector('[data-disp-again="sms"]'), 'vendor A: a 409 RECENT offers Send again');
    // the same vendor reloaded keeps the words and the button
    await W.M.loadDispatch(); await settle();
    ok(!!W.doc.querySelector('[data-disp-again="sms"]') && /last 10 minutes/.test(text(W.$('wo-disp-msg'))), 'the same vendor reloaded keeps them');
    W.$('ed_vendor').value = 'v2';
    await W.M.saveEdit(); await settle();
    eq(W.M.state.wos.find((x) => x.id === 'w1').vendor_id, 'v2', 'the vendor change was saved');
    ok(!W.doc.querySelector('[data-disp-again]'), 'vendor B: no Send again left over from vendor A');
    ok(!/last 10 minutes/.test(text(W.$('wo-disp-msg'))), 'vendor B: vendor A\'s 409 words are gone');

    const S2 = world({ preview: { status: 200, data: ON() }, post: () => ({ status: 202, data: { status: 'sent', to: '***-***-0142', recorded: true, work_order: clone(WOS[0]) } }) });
    await S2.M.ready; await settle();
    await S2.M.openDrawer('w1'); await settle();
    S2.doc.querySelector('[data-disp-send="sms"]').click(); await settle();
    S2.doc.querySelector('[data-disp-yes]').click(); await settle();
    ok(/✓ Sent to \*\*\*-\*\*\*-0142\./.test(text(S2.$('wo-disp-msg'))), 'a send to the same vendor still shows its result after the reload');
  }

  section('4d. the job follows what the server recorded (RB-1)');
  {
    const L = require(path.join(ROOT, 'layers/maintenance/artifact/wo-logic.js'));
    const orig = { summary: 'Old', reported_by: 'Pat' };
    const fresh = { summary: 'Old', reported_by: 'Pat', dispatches: [{ channel: 'sms', at: '2026-12-12T10:00:00+00:00' }], dispatch_seq: 2, dispatch_unclear: { sms: 'x' } };
    eq(L.rebaseDetails(orig, { summary: 'New', reported_by: 'Pat' }, fresh),
      { summary: 'New', reported_by: 'Pat', dispatches: fresh.dispatches, dispatch_seq: 2, dispatch_unclear: { sms: 'x' } },
      'rebaseDetails: the edited key from the drawer, every server key from the fresh row');
    eq(L.rebaseDetails(orig, { summary: 'Old' }, fresh),
      { summary: 'Old', dispatches: fresh.dispatches, dispatch_seq: 2, dispatch_unclear: { sms: 'x' } },
      'rebaseDetails: a key the edit cleared is removed, the rest kept');
    eq(L.rebaseDetails({ summary: 'Old', dispatch_seq: 1 }, { summary: 'New', dispatch_seq: 1 }, { summary: 'Old' }),
      { summary: 'New' }, 'rebaseDetails: an old copy of a server key is never written back');
    eq(L.rebaseDetails(orig, { summary: 'New', reported_by: 'Pat' }, null), { summary: 'New' }, 'rebaseDetails: no fresh details: only the edit');

    // a drawer Save after the server recorded a send the board never adopted
    const SERVER = { summary: 'Leaking trap', dispatches: [{ at: '2026-12-12T10:00:00+00:00', channel: 'sms', to_masked: '***-***-0142' }], dispatch_seq: 1, dispatch_unclear: { sms: 'k1' } };
    const W = world({ preview: { status: 200, data: ON() } });
    await W.M.ready; await settle();
    await W.M.openDrawer('w1'); await settle();
    W.db.wos.find((x) => x.id === 'w1').details = clone(SERVER);           // another tab / a dropped answer
    W.$('ed_reporter').value = 'Pat Rivergate';
    await W.M.saveEdit(); await settle();
    const p = W.calls.filter((c) => c.method === 'PATCH');
    eq(p.length, 1, 'one PATCH');
    eq(p[0] && p[0].body.details, Object.assign(clone(SERVER), { reported_by: 'Pat Rivergate' }),
      'the PATCH carries the server\'s send record as it is now, plus the edit');
    const gi = W.calls.findIndex((c) => c.method === 'GET' && c.url === '/api/work-orders/w1');
    ok(gi >= 0 && gi < W.calls.indexOf(p[0]), 'the job is read again before the PATCH');

    // the read fails: the save goes on as before
    const X = world({ preview: { status: 200, data: ON() }, getRow: () => 0 });
    await X.M.ready; await settle();
    await X.M.openDrawer('w1'); await settle();
    X.$('ed_reporter').value = 'Pat Rivergate';
    await X.M.saveEdit(); await settle();
    eq(X.calls.filter((c) => c.method === 'PATCH').map((c) => c.body.details), [{ summary: 'Leaking trap', reported_by: 'Pat Rivergate' }],
      'a failed read: the drawer\'s copy is sent, as before');

    // a refusal that moved the server's record: the job is read again and adopted
    const R = world({ preview: { status: 200, data: ON() }, post: (b, db) => {
      db.wos.find((x) => x.id === 'w1').details = clone(SERVER);
      return { status: 502, data: { detail: 'the text may or may not have gone out; check with the vendor before sending again (Send again sends a new copy). Nothing was recorded as sent' } };
    } });
    await R.M.ready; await settle();
    await R.M.openDrawer('w1'); await settle();
    R.doc.querySelector('[data-disp-send="sms"]').click(); await settle();
    R.doc.querySelector('[data-disp-yes]').click(); await settle();
    eq(R.M.state.wos.find((x) => x.id === 'w1').details, SERVER, 'after a 502 the listed job holds the server\'s record');
    ok(/Sent before: Text 2026-12-12 10:00/.test(text(box(R))), 'and the drawer shows it');
    ok(!!R.doc.querySelector('[data-disp-again="sms"]'), 'the unclear answer still offers Send again');

    // the drawer was closed before the answer came back
    const C = world({ preview: { status: 200, data: ON() }, post: (b, db) => {
      db.wos.find((x) => x.id === 'w1').details = clone(SERVER);
      return { status: 409, data: { detail: "this text already went out earlier under the job's last number, so it was not sent again; use Send again to send a new copy" } };
    } });
    await C.M.ready; await settle();
    await C.M.openDrawer('w1'); await settle();
    C.doc.querySelector('[data-disp-send="sms"]').click(); await settle();
    C.doc.querySelector('[data-disp-yes]').click();
    C.M.closeDrawer();
    await settle();
    eq(C.M.state.wos.find((x) => x.id === 'w1').details, SERVER, 'drawer closed before the answer: the listed job still follows the server');
  }

  section('6. the page');
  {
    ok(!/not built yet/i.test(HTML) && !/NOT BUILT/.test(HTML), 'the page no longer says sending is not built');
    ok(/id="wo-ed-dispatch"/.test(HTML), 'the drawer has the Send-to-vendor card');
    ok(/switched off/i.test(HTML), 'the page says sending is switched off until the owner turns it on');
  }

  console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: crashed: ' + (e && e.stack || e)); process.exit(1); });
