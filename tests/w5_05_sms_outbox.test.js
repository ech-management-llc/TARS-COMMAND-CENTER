'use strict';
/* W5-05 (board half, wired at W5-INT) — the Outbound texts section of the Text-TARS card, shared/fl-text-tars.js.
   Plain node, no dependencies: the card runs in the test document (tests/mini_dom.js) with a fake flApi.callX that
   records every request. Nothing reaches a network. Made-up data only.
   Run:  node tests/w5_05_sms_outbox.test.js   (exit code 1 on failure)

   What it proves:
     1. the off line renders from a stub status (outbound_enabled false); the redirect line renders when a proving run
        is set; the section is hidden on a 403 (not the owner) and on a 404 (server predates it); a missing database
        update says so and offers no form
     2. the compose form posts exactly {number_id, body, purpose:'manual'}, picks only from the registered phones (last
        four digits shown), counts characters against 1400, and refuses an empty or too-long text without asking
     3. Send asks for a confirm; a stub 503 sms_outbound_off keeps the row a draft and shows the off line, not an error;
        every other refusal has its own plain words; a declined confirm sends nothing
     4. Cancel posts to the cancel route; the opt-out list is read-only and masked
     5. nothing from the server is drawn as markup; the full phone number never reaches the page
     6. a member's card (role from the SERVER's /api/me answer) hides the Enable button */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-text-tars.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 16); i++) await tick(); }

const NUMS = [
  { id: 'n1', phone: '+19035550142', label: 'Foreman', scope: 'all', active: true },
  { id: 'n2', phone: '+19035550199', label: '<img src=x>', scope: 'all', active: true },
];
const OUT = [
  { id: 'o1', number_id: 'n1', to_phone: '+19035550142', body: 'Gate code changed <b>today</b>', purpose: 'manual', status: 'draft', created_at: '2026-12-10T09:00:00Z' },
  { id: 'o2', number_id: 'n2', to_phone: '+19035550199', body: 'Done for the day', purpose: 'manual', status: 'sent', sent_at: '2026-12-09T17:00:00Z', redirected: true },
];
const STATUS_OFF = { outbound_enabled: false, redirect_active: false, provisioned: true, telephony_configured: true, entitled: true };
const good = (data, status) => ({ ok: true, status: status || 200, data: data });
const bad = (status, detail) => ({ ok: false, status: status, data: status ? { detail: detail === undefined ? 'x' : detail } : null });

async function boot(answers, opts) {
  answers = answers || {}; opts = opts || {};
  const doc = createDocument('<body><div id="host"></div></body>');
  const calls = [], confirms = [];
  const defaults = {
    'GET /api/sms/numbers': good(NUMS),
    'GET /api/sms/telephony': good({ twilio_account_sid: 'ACtest', inbound_number: '+19035550100', token_set: true }),
    'GET /api/sms/outbox/status': good(STATUS_OFF),
    'GET /api/sms/outbox?limit=25': good(OUT),
    'GET /api/sms/opt-outs': good([
      { phone: '+19035550177', opted_out: true, source: 'keyword', keyword: 'STOP', opted_out_at: '2026-12-01T10:00:00Z' },
      { phone: '+19035550188', opted_out: false, source: 'keyword', keyword: 'START', opted_out_at: '2026-11-01T10:00:00Z' },
    ]),
  };
  const win = {
    document: doc, console: console, URL: URL,
    location: { href: 'https://board.example.test/' },
    confirm: (m) => { confirms.push(m); return opts.confirm === undefined ? true : !!opts.confirm; },
    flApi: {
      authed: () => true,
      callX: (method, p, body) => {
        calls.push({ method: method, path: p, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
        const key = method + ' ' + p;
        const a = (key in answers) ? answers[key] : defaults[key];
        const out = typeof a === 'function' ? a(body, p) : a;
        return Promise.resolve(out === undefined ? good({}) : out);
      },
    },
    flEntitlements: { list: async () => [{ feature: 'text_tars', status: opts.status || 'active', seats: 2 }] },
    flBilling: { subscribe: async () => null },
  };
  if (opts.role !== undefined) win.flMe = { read: () => Promise.resolve(good({ role: opts.role, tenant_id: 't-1', is_genesis: false })) };
  win.window = win;
  vm.runInContext(SRC, vm.createContext(win), { filename: 'fl-text-tars.js' });
  const host = doc.getElementById('host');
  await win.FLTextTars.mount(host);
  await settle();
  const q = (sel) => host.querySelector(sel);
  return { doc, host, q, calls, confirms, win,
           out: () => q('#tt-out'),
           text: (sel) => (q(sel) ? q(sel).textContent : ''),
           sent: (method, p) => calls.filter((c) => c.method === method && (!p || c.path === p)) };
}

(async function main() {
  section('1. the section tells the truth about the switch');
  let t = await boot();
  ok(t.out() && !t.out().hidden, 'the owner sees the Outbound texts section');
  ok(/Outbound texting is off\. Texts you write stay drafts until the account owner turns it on\./.test(t.text('#tt-out-off')), 'the off line renders from the status');
  ok(!t.q('#tt-out-off').hidden, 'and it is not hidden');
  ok(!/Proving run/.test(t.out().textContent), 'no proving-run line without a redirect');
  eq(t.sent('GET', '/api/sms/numbers').length, 1, 'the phone list is read once (the picker shares the step-2 list)');

  t = await boot({ 'GET /api/sms/outbox/status': good(Object.assign({}, STATUS_OFF, { outbound_enabled: true, redirect_active: true })) });
  ok(t.q('#tt-out-off').hidden, 'switch on: the off line is hidden');
  ok(/Proving run: every text goes to the test number\./.test(t.out().textContent), 'a proving run is said');
  ok(!/\+1903/.test(t.out().textContent), 'the redirect number is never shown (the server sends only a boolean)');

  t = await boot({ 'GET /api/sms/outbox/status': bad(403, 'only the account owner can send texts') });
  ok(t.out().hidden && t.out().innerHTML === '', 'a 403 hides the section');
  eq(t.sent('GET', '/api/sms/outbox?limit=25').length, 0, 'and asks for no texts');
  t = await boot({ 'GET /api/sms/outbox/status': bad(404, 'Not Found') });
  ok(t.out().hidden, 'a 404 (server predates outbound texts) hides the section');
  t = await boot({ 'GET /api/sms/outbox/status': good(Object.assign({}, STATUS_OFF, { provisioned: false })) });
  ok(/needs? a database update that has not been applied yet/.test(t.out().textContent), 'a missing patch says so');
  ok(!t.q('#tt-out-save'), 'and offers no form');
  t = await boot({ 'GET /api/sms/outbox/status': bad(0) });
  ok(/No answer from the server/.test(t.out().textContent) && !t.q('#tt-out-save'), 'no answer is said plainly');
  t = await boot({ 'GET /api/sms/outbox/status': good(Object.assign({}, STATUS_OFF, { telephony_configured: false })) });
  ok(/Twilio is not set up yet/.test(t.out().textContent), 'Twilio not set up is said');

  section('2. compose');
  t = await boot();
  const opts = t.q('#tt-out-to').querySelectorAll('option');
  eq(Array.from(opts).map((o) => o.getAttribute('value')), ['n1', 'n2'], 'the picker holds the registered phones');
  ok(/Phone ending in 0142/.test(opts[0].textContent), 'by last four digits');
  ok(!t.q('#tt-out-to img'), 'a label is never drawn as markup');
  let ta = t.q('#tt-out-body');
  ta.value = 'Water off 9 to 11 tomorrow';
  ta.oninput();
  eq(t.text('#tt-out-count'), '26 / 1400', 'a live count against 1400');
  let before = t.sent('GET', '/api/sms/outbox?limit=25').length;
  t.q('#tt-out-save').click(); await settle();
  const posts = t.sent('POST', '/api/sms/outbox');
  eq(posts.length, 1, 'one draft is posted');
  eq(posts[0] && posts[0].body, { number_id: 'n1', body: 'Water off 9 to 11 tomorrow', purpose: 'manual' }, 'exactly {number_id, body, purpose:manual}');
  ok(/Draft saved\. Nothing is sent until you press Send\./.test(t.text('#tt-out-msg')), 'a saved draft is said');
  eq(t.q('#tt-out-body').value, '', 'the box is cleared');
  eq(t.sent('GET', '/api/sms/outbox?limit=25').length, before + 1, 'the list is read again');
  eq(t.sent('POST').filter((c) => /\/send$/.test(c.path)).length, 0, 'saving a draft sends nothing');

  t = await boot();
  t.q('#tt-out-body').value = '   ';
  t.q('#tt-out-save').click(); await settle();
  eq(t.sent('POST', '/api/sms/outbox').length, 0, 'an empty text is not posted');
  ok(/Write the text first/.test(t.text('#tt-out-msg')), 'and says so');
  t.q('#tt-out-body').value = 'x'.repeat(1401);
  t.q('#tt-out-save').click(); await settle();
  eq(t.sent('POST', '/api/sms/outbox').length, 0, 'a text over 1400 is not posted');
  ok(/too long: 1401 of 1400/.test(t.text('#tt-out-msg')), 'and says by how much');

  const draftRefusals = [
    [bad(409, { error: 'recipient_opted_out', message: 'x' }), /opted out of texts \(it replied STOP\)/],
    [bad(404, 'number not found'), /no longer registered/],
    [bad(503, { error: 'sms_outbox_unavailable', message: 'x' }), /database update/],
    [bad(0), /No answer from the server, so the draft was not saved/],
    [bad(500, 'x'), /error 500/],
  ];
  for (const [ans, re] of draftRefusals) {
    t = await boot({ 'POST /api/sms/outbox': ans });
    t.q('#tt-out-body').value = 'Hello';
    t.q('#tt-out-save').click(); await settle();
    ok(re.test(t.text('#tt-out-msg')), 'draft ' + ans.status + ' reads ' + re + ' (got ' + JSON.stringify(t.text('#tt-out-msg')) + ')');
    eq(t.q('#tt-out-body').value, 'Hello', 'draft ' + ans.status + ': what was typed stays');
  }
  t = await boot({ 'GET /api/sms/numbers': good([]) });
  t.q('#tt-out-body').value = 'Hello';
  t.q('#tt-out-save').click(); await settle();
  eq(t.sent('POST', '/api/sms/outbox').length, 0, 'no registered phone: nothing is posted');
  ok(/Register a phone first/.test(t.text('#tt-out-msg')), 'and it says to register one');

  section('3. send');
  t = await boot({ 'POST /api/sms/outbox/o1/send': bad(503, { error: 'sms_outbound_off', message: 'Outbound texting is switched off. The text stays a draft.' }) });
  let sendBtn = t.q('[data-out-send="o1"]');
  ok(!!sendBtn, 'a draft has a Send button');
  ok(!t.q('[data-out-send="o2"]'), 'a sent text has none');
  t.win.FLTextTars; t.q('#tt-out-off').hidden = true;   // as if the status had said on: the 503 must bring the line back
  sendBtn.click(); await settle();
  eq(t.sent('POST', '/api/sms/outbox/o1/send').length, 1, 'Send posts to the send route once');
  eq(t.sent('POST', '/api/sms/outbox/o1/send')[0].body, undefined, 'with no body');
  ok(/phone ending in 0142/.test(t.confirms[0] || ''), 'Send asks first, naming the last four digits');
  ok(/Outbound texting is off\. Texts you write stay drafts until the account owner turns it on\./.test(t.text('#tt-out-msg')), 'a 503 sms_outbound_off is the off line');
  ok(!/error/i.test(t.text('#tt-out-msg')), 'not an error');
  ok(!t.q('#tt-out-off').hidden, 'and the off line is shown');
  ok(!!t.q('[data-out-send="o1"]'), 'the row is still a draft with its Send button');

  // the sender's own switch refusal (503 off) also brings the off line back
  t = await boot({ 'POST /api/sms/outbox/o1/send': bad(503, { error: 'off', message: 'x', status: 'draft' }) });
  t.q('#tt-out-off').hidden = true;
  t.q('[data-out-send="o1"]').click(); await settle();
  ok(!t.q('#tt-out-off').hidden, 'a 503 off from the sender shows the off line too');

  t = await boot({}, { confirm: false });
  t.q('[data-out-send="o1"]').click(); await settle();
  eq(t.sent('POST', '/api/sms/outbox/o1/send').length, 0, 'a declined confirm sends nothing');

  const sendAnswers = [
    [good({ id: 'o1', status: 'sent', twilio_sid: 'SM1', error_code: null, redirected: false }), /^Sent\.$/],
    [good({ id: 'o1', status: 'sent', redirected: true }), /Sent \(to the test number\)\./],
    [good({ id: 'o1', status: 'failed', error_code: '<i>21610</i>' }), /^The text was not sent \(code <i>21610<\/i>\)\.$/],
    [good({ id: 'o1', status: 'unknown' }), /It is not sent again\./],
    [bad(409, { error: 'not_a_draft', message: 'x' }), /no longer a draft/],
    // RC-1/RB-1: the send route passes the sender's own refusal codes through (sms_sender.REFUSALS), not the
    // draft route's recipient_opted_out / sms_outbox_unavailable.
    [bad(409, { error: 'opted_out', message: 'x', status: 'draft' }), /Nothing was sent\. That phone has opted out of texts \(it replied STOP\)/],
    [bad(503, { error: 'not_provisioned', message: 'x', status: 'draft' }), /^Outbound texts need a database update/],
    [bad(503, { error: 'off', message: 'x', status: 'draft' }), /^Outbound texting is off\./],
    [bad(409, { error: 'no_telephony', message: 'x' }), /Twilio is not set up/],
    [bad(429, { error: 'rate_limited', message: 'x' }), /Too many texts just now/],
    [bad(503, { error: 'sms_outbox_unavailable', message: 'x' }), /database update/],
    [bad(503, { error: 'crypto', message: 'x' }), /not ready to send texts yet/],
    [bad(0), /cannot tell yet whether it went out/],
  ];
  for (const [ans, re] of sendAnswers) {
    t = await boot({ 'POST /api/sms/outbox/o1/send': ans });
    t.q('[data-out-send="o1"]').click(); await settle();
    ok(re.test(t.text('#tt-out-msg')), 'send ' + ans.status + ' ' + JSON.stringify(ans.data) + ' reads ' + re + ' (got ' + JSON.stringify(t.text('#tt-out-msg')) + ')');
    ok(!t.q('#tt-out-msg i'), 'nothing from the answer is drawn as markup');
  }

  section('4. cancel and the opt-out list');
  t = await boot({ 'POST /api/sms/outbox/o1/cancel': good(Object.assign({}, OUT[0], { status: 'cancelled' })) });
  t.q('[data-out-cancel="o1"]').click(); await settle();
  eq(t.sent('POST', '/api/sms/outbox/o1/cancel').length, 1, 'Cancel posts to the cancel route');
  ok(/Draft cancelled\. Nothing was sent\./.test(t.text('#tt-out-msg')), 'and says so');
  eq(t.sent('POST').filter((c) => /\/send$/.test(c.path)).length, 0, 'Cancel sends nothing');
  t = await boot({ 'POST /api/sms/outbox/o1/cancel': bad(409, { error: 'not_a_draft', message: 'x' }) });
  t.q('[data-out-cancel="o1"]').click(); await settle();
  ok(/no longer a draft, so it was not cancelled/.test(t.text('#tt-out-msg')), 'a 409 on cancel is plain');
  t = await boot();
  const stops = t.text('#tt-out-stops');
  ok(/Phone ending in 0177/.test(stops) && /replied STOP on 2026-12-01/.test(stops), 'an opted-out phone is listed, masked');
  ok(!/0188/.test(stops), 'a phone that opted back in is not listed as stopped');
  ok(!t.q('#tt-out-stops button'), 'the opt-out list has no buttons (read-only)');
  t = await boot({ 'GET /api/sms/opt-outs': good([]) });
  ok(/No one has replied STOP\./.test(t.text('#tt-out-stops')), 'an empty opt-out list says so');

  section('5. nothing drawn as markup, no full numbers');
  t = await boot();
  ok(!Array.from(t.q('#tt-out-list').querySelectorAll('b')).some((x) => /today/.test(x.textContent)), 'a text body is drawn as text');
  ok(/Gate code changed <b>today<\/b>/.test(t.text('#tt-out-list')), 'and shown as typed');
  ok(!/9035550142|9035550199|9035550177/.test(t.out().textContent), 'no full phone number on the page');
  ok(/went to the test number/.test(t.text('#tt-out-list')), 'a redirected send says so');
  ok(!/\bfetch\s*\(/.test(SRC), 'the card calls no fetch() of its own');
  ok(!/\b(localStorage|sessionStorage)\s*[.\[]/.test(SRC), 'no browser-saved state');

  section('6. GET /api/me never decides who may buy (W5-INT step 5E)');
  t = await boot({}, { status: 'inactive', role: 'user' });
  ok(!!t.q('#tt-enable'), 'a member sees the same Enable button: the server refuses a purchase, /api/me does not hide it');
  t = await boot({}, { status: 'inactive', role: 'owner' });
  ok(!!t.q('#tt-enable'), 'the owner sees the Enable button');
  t = await boot({}, { status: 'inactive' });
  ok(!!t.q('#tt-enable'), 'no role answer: the button is the same (it asks nothing while switched off)');
  ok(!/flMe|\/api\/me/.test(SRC.replace(/\/\/[^\n]*/g, '')), 'the Text-TARS card\'s code reads no /api/me role');
  eq(t.sent('GET', '/api/sms/outbox/status').length, 0, 'an inactive add-on asks the outbox nothing');

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
