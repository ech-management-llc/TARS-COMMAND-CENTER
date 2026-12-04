'use strict';
/* Wave 2a integration (W2-30 follow-up) — the Text-TARS setup card's own steps, shared/fl-text-tars.js.
   The phone step and the Twilio save used the old silent helpers: a full list, a refusal and a server
   that was down all showed nothing, and the phone step showed numbers in full. They now ask through
   flApi.callX. Plain node, no dependencies: the card runs in the test document (tests/mini_dom.js)
   with a fake flApi.callX that records every request. Nothing reaches a network. Made-up data only.
   Run:  node tests/w2a_text_tars_setup.test.js   (exit code 1 on failure)

   What it proves:
     1. the phone list shows the last four digits only; the full number never reaches the page
     2. adding a phone: a full list (409), a refusal (403), a number not accepted (422), a server
        that is down (0) and any other error each show their own plain words, and what was typed
        stays; a good add is sent in +1 format and the list is read again
     3. removing a phone: the same, and a refused remove leaves the list as it is
     4. a list that cannot be read says why, never "No phones registered yet"
     5. Twilio: the saved state is told apart (connected, not connected, not active, no answer);
        a save sends only the boxes that were filled in, and each refusal shows plain words
     6. the old silent helpers (flSms.*) are not used by the card any more
     7. the Enable path is untouched: an inactive add-on asks the setup routes nothing
   The checkout switch itself stays pinned by tests/w113_checkout.test.js and w113_board.test.js. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-text-tars.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }

const NUMS = [
  { id: 'n1', phone: '+19035550142', label: 'Foreman', scope: 'all' },
  { id: 'n2', phone: '+19035550199', label: '<img src=x onerror=alert(1)>', scope: 'all' },
];
const good = (data, status) => ({ ok: true, status: status || 200, data: data });
const bad = (status, detail) => ({ ok: false, status: status, data: status ? { detail: detail || 'x' } : null });

// answers: { 'METHOD /path': answer | (body) => answer }. Defaults: two phones, Twilio connected.
async function boot(answers, opts) {
  answers = answers || {}; opts = opts || {};
  const doc = createDocument('<body><div id="host"></div></body>');
  const calls = [];
  const legacy = { n: 0 };
  const spy = () => { legacy.n++; return Promise.resolve(null); };
  const defaults = {
    'GET /api/sms/numbers': good(NUMS),
    'GET /api/sms/telephony': good({ twilio_account_sid: 'ACtest', inbound_number: '+19035550100', token_set: true }),
  };
  const win = {
    document: doc, console: console, URL: URL,
    location: { href: 'https://board.example.test/' },
    flApi: {
      authed: () => true,
      callX: (method, p, body) => {
        calls.push({ method: method, path: p, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
        if (opts.throwOn === method + ' ' + p) return Promise.reject(new Error('boom'));
        const key = method + ' ' + p.replace(/\/n\d+$/, '/{id}');
        const a = (key in answers) ? answers[key] : ((method + ' ' + p) in answers ? answers[method + ' ' + p] : defaults[key]);
        const out = typeof a === 'function' ? a(body, p) : a;
        return Promise.resolve(out === undefined ? good({}) : out);
      },
    },
    flEntitlements: { list: async () => [{ feature: 'text_tars', status: opts.status || 'active', seats: 2 }] },
    flBilling: { subscribe: spy },
    flSms: { getTelephony: spy, setTelephony: spy, listNumbers: spy, addNumber: spy, removeNumber: spy },
  };
  win.window = win;
  vm.runInContext(SRC, vm.createContext(win), { filename: 'fl-text-tars.js' });
  const host = doc.getElementById('host');
  await win.FLTextTars.mount(host);
  await settle();
  const q = (sel) => host.querySelector(sel);
  return { doc, host, q, calls, legacy, win,
           text: (sel) => (q(sel) ? q(sel).textContent : ''),
           sent: (method) => calls.filter((c) => c.method === method) };
}
async function addPhone(t, phone, label) {
  t.q('#tt-phone').value = phone; t.q('#tt-label').value = label || '';
  t.q('#tt-add').click();
  await settle();
}

(async function main() {
  section('1. the phone list shows the last four digits only');
  {
    const t = await boot();
    const html = t.host.innerHTML;
    ok(/Phone ending in 0142/.test(t.text('#tt-list')) && /Phone ending in 0199/.test(t.text('#tt-list')), 'each phone shows as "Phone ending in" its last four');
    ok(html.indexOf('9035550142') < 0 && html.indexOf('9035550199') < 0 && html.indexOf('+1903') < 0, 'no full number anywhere in the card');
    ok(/Foreman/.test(t.text('#tt-list')), 'the label still shows');
    ok(t.host.querySelector('img') === null, 'a label carrying markup draws no element');
    ok(t.text('#tt-list').indexOf('<img src=x onerror=alert(1)>') >= 0, 'and shows as plain text');
    eq(t.host.querySelectorAll('#tt-list [data-id]').length, 2, 'one remove button per phone');
    const short = await boot({ 'GET /api/sms/numbers': good([{ id: 'n1', phone: '12', label: '' }, { id: 'n3', phone: null }]) });
    ok(/Phone \(number hidden\)/.test(short.text('#tt-list')) && short.host.innerHTML.indexOf('>12<') < 0, 'a number too short to mask is hidden, not shown');
    const none = await boot({ 'GET /api/sms/numbers': good([]) });
    ok(/No phones registered yet\./.test(none.text('#tt-list')), 'an empty list says so');
  }

  section('2. adding a phone');
  {
    const cases = [
      [bad(409, 'the allow-list is full (10 registered phones)'), /^The list is full\. Remove a phone before adding another\.$/, 'a full list (409)'],
      [bad(403, 'feature text_tars is not active'), /^Phones cannot be added: Text-TARS is not active on this account\.$/, 'a refusal (403)'],
      [bad(403, 'you can only register a phone for an active member of your own tenant'), /^That phone can only be added for someone on your own team\.$/, 'a refusal about the team (403)'],
      [bad(422, 'bad phone'), /^That phone number was not accepted\. Check it and try again\.$/, 'a number the server will not take (422)'],
      [bad(0), /^No answer from the server, so the phone was not added\. Try again\.$/, 'a server that is down (0)'],
      [bad(500, 'oops'), /^The phone could not be added just now \(error 500\)\.$/, 'any other error (500)'],
    ];
    for (const [answer, words, tag] of cases) {
      const t = await boot({ 'POST /api/sms/numbers': answer });
      const reads = t.sent('GET').filter((c) => c.path === '/api/sms/numbers').length;
      await addPhone(t, '(903) 555-0177', 'Plumber');
      ok(words.test(t.text('#tt-nums-msg')), tag + ' shows plain words (got ' + JSON.stringify(t.text('#tt-nums-msg')) + ')');
      eq([t.q('#tt-phone').value, t.q('#tt-label').value], ['(903) 555-0177', 'Plumber'], tag + ': what was typed stays, to try again');
      eq(t.sent('GET').filter((c) => c.path === '/api/sms/numbers').length, reads, tag + ': the list is not read again');
      ok(/Phone ending in 0142/.test(t.text('#tt-list')), tag + ': the list stays on screen');
    }
    const t = await boot({ 'POST /api/sms/numbers': (b) => good(Object.assign({ id: 'n9' }, b), 201) });
    await addPhone(t, '(903) 555-0177', 'Plumber');
    eq(t.sent('POST'), [{ method: 'POST', path: '/api/sms/numbers', body: { phone: '+19035550177', label: 'Plumber', scope: 'all' } }], 'a good add is one POST, the number in +1 format');
    eq([t.q('#tt-phone').value, t.q('#tt-label').value], ['', ''], 'the boxes are cleared');
    ok(/^Phone added \(ending in 0177\)\.$/.test(t.text('#tt-nums-msg')), 'and the words say it was added, by its last four');
    eq(t.sent('GET').filter((c) => c.path === '/api/sms/numbers').length, 2, 'the list is read again');
    await addPhone(t, '+44 20 7946 0958', '');
    eq(t.sent('POST')[1].body, { phone: '+442079460958', label: null, scope: 'all' }, 'a number typed with + is kept as typed (digits only); a blank label goes up as null');

    const u = await boot();
    await addPhone(u, '555-0142', '');
    eq(u.sent('POST').length, 0, 'a number without its area code is not sent');
    ok(/Type the full phone number with its area code/.test(u.text('#tt-nums-msg')), 'and the words say what to type');
    await addPhone(u, '   ', '');
    eq(u.sent('POST').length, 0, 'an empty box sends nothing');

    const boom = await boot({}, { throwOn: 'POST /api/sms/numbers' });
    await addPhone(boom, '9035550177', '');
    ok(/No answer from the server, so the phone was not added/.test(boom.text('#tt-nums-msg')), 'a helper that fails outright reads as no answer, never a crash');
  }

  section('3. removing a phone');
  {
    const t = await boot({ 'DELETE /api/sms/numbers/{id}': good({}, 204) });
    t.host.querySelector('#tt-list [data-id="n1"]').click();
    await settle();
    eq(t.sent('DELETE'), [{ method: 'DELETE', path: '/api/sms/numbers/n1' }], 'one DELETE for that phone');
    ok(/^Phone removed\.$/.test(t.text('#tt-nums-msg')), 'the words say it was removed');
    eq(t.sent('GET').filter((c) => c.path === '/api/sms/numbers').length, 2, 'the list is read again');

    const gone = await boot({ 'DELETE /api/sms/numbers/{id}': bad(404, 'number not found') });
    gone.host.querySelector('#tt-list [data-id="n2"]').click();
    await settle();
    ok(/^That phone was already removed\.$/.test(gone.text('#tt-nums-msg')), 'already removed (404) says so');
    eq(gone.sent('GET').filter((c) => c.path === '/api/sms/numbers').length, 2, 'and the list is read again');

    const cases = [
      [bad(403, 'feature text_tars is not active'), /^Phones cannot be removed: Text-TARS is not active on this account\.$/, 'a refusal (403)'],
      [bad(0), /^No answer from the server, so the phone was not removed\. Try again\.$/, 'a server that is down (0)'],
      [bad(502, 'bad gateway'), /^The phone could not be removed just now \(error 502\)\.$/, 'any other error (502)'],
    ];
    for (const [answer, words, tag] of cases) {
      const r = await boot({ 'DELETE /api/sms/numbers/{id}': answer });
      r.host.querySelector('#tt-list [data-id="n1"]').click();
      await settle();
      ok(words.test(r.text('#tt-nums-msg')), tag + ' shows plain words (got ' + JSON.stringify(r.text('#tt-nums-msg')) + ')');
      eq(r.sent('GET').filter((c) => c.path === '/api/sms/numbers').length, 1, tag + ': the list is not read again');
      ok(/Phone ending in 0142/.test(r.text('#tt-list')), tag + ': the phone is still listed');
    }
  }

  section('4. a list that cannot be read says why');
  {
    const cases = [
      [bad(403, 'feature text_tars is not active'), /^Phones cannot be shown: Text-TARS is not active on this account\.$/],
      [bad(0), /^No answer from the server, so the phone list could not be loaded\. Try again\.$/],
      [bad(500, 'oops'), /^The phone list could not be loaded just now \(error 500\)\.$/],
    ];
    for (const [answer, words] of cases) {
      const t = await boot({ 'GET /api/sms/numbers': answer });
      ok(words.test(t.text('#tt-list')), 'status ' + answer.status + ' shows plain words (got ' + JSON.stringify(t.text('#tt-list')) + ')');
      ok(!/No phones registered yet/.test(t.text('#tt-list')), 'status ' + answer.status + ': never "No phones registered yet"');
    }
  }

  section('5. Twilio: saved state and save');
  {
    const t = await boot();
    eq(t.text('#tt-tw-msg'), 'Connected: your number ending in 0100 (token saved)', 'connected shows the last four of the line');
    const states = [
      [good({ inbound_number: '+19035550100', token_set: false }), 'Connected: your number ending in 0100 (no token saved yet)'],
      [good({ inbound_number: null, token_set: true }), 'Token saved. No Twilio number saved yet.'],
      [bad(404, 'no telephony configured'), 'Not connected yet.'],
      [bad(403, 'feature text_tars is not active'), 'Twilio cannot be set up here: Text-TARS is not active on this account.'],
      [bad(0), 'No answer from the server, so we cannot tell if Twilio is connected. Try again.'],
      [bad(500, 'oops'), 'Twilio could not be checked just now (error 500).'],
    ];
    for (const [answer, words] of states) {
      const s = await boot({ 'GET /api/sms/telephony': answer });
      eq(s.text('#tt-tw-msg'), words, 'state for status ' + answer.status + (answer.ok ? ' ' + JSON.stringify(answer.data) : ''));
    }

    t.q('#tt-tw-save').click();
    await settle();
    eq(t.sent('POST').length, 0, 'saving with every box empty sends nothing');
    eq(t.text('#tt-tw-msg'), 'Fill in at least one box, then save.', 'and says what to do');

    t.q('#tt-sid').value = ' ACrivergate01 '; t.q('#tt-tok').value = 'made-up-token'; t.q('#tt-num').value = '903 555 0100';
    t.q('#tt-tw-save').click();
    await settle();
    eq(t.sent('POST'), [{ method: 'POST', path: '/api/sms/telephony', body: { twilio_account_sid: 'ACrivergate01', twilio_auth_token: 'made-up-token', inbound_number: '+19035550100' } }], 'all three boxes: one POST, trimmed, the number in +1 format');
    eq(t.q('#tt-tok').value, '', 'the token box is emptied after a good save');
    eq(t.text('#tt-tw-msg'), 'Saved. The token is stored encrypted and is not shown again.', 'the words say it was saved');
    ok(t.host.innerHTML.indexOf('made-up-token') < 0, 'the token is nowhere on the page');

    const one = await boot();
    one.q('#tt-num').value = '+1 (903) 555-0111';
    one.q('#tt-tw-save').click();
    await settle();
    eq(one.sent('POST')[0].body, { inbound_number: '+19035550111' }, 'only the box that was filled in is sent (an empty box keeps what is saved)');
    eq(one.text('#tt-tw-msg'), 'Saved.', 'no token was sent, so the words do not talk about one');

    const badNum = await boot();
    badNum.q('#tt-sid').value = 'ACrivergate01'; badNum.q('#tt-num').value = '555-0100';
    badNum.q('#tt-tw-save').click();
    await settle();
    eq(badNum.sent('POST').length, 0, 'a Twilio number without its area code is not sent');
    ok(/Type your Twilio number in full/.test(badNum.text('#tt-tw-msg')), 'and the words say what to type');

    const fails = [
      [bad(403, 'feature text_tars is not active'), 'Not saved: Text-TARS is not active on this account.'],
      [bad(503, 'secret encryption is not configured on the server'), 'Not saved: the server is not set up to keep the token safely yet.'],
      [bad(422, 'bad'), 'Not saved: those details were not accepted. Check them and try again.'],
      [bad(0), 'No answer from the server, so nothing was saved. Try again.'],
      [bad(500, 'oops'), 'Twilio could not be saved just now (error 500). Nothing was saved.'],
    ];
    for (const [answer, words] of fails) {
      const f = await boot({ 'POST /api/sms/telephony': answer });
      f.q('#tt-tok').value = 'made-up-token';
      f.q('#tt-tw-save').click();
      await settle();
      eq(f.text('#tt-tw-msg'), words, 'a save answered ' + answer.status + ' shows plain words');
      eq(f.q('#tt-tok').value, 'made-up-token', 'status ' + answer.status + ': what was typed stays, to try again');
      ok(!/Saved/.test(f.text('#tt-tw-msg')), 'status ' + answer.status + ': never says Saved');
    }
  }

  section('6. the old silent helpers are not used by the card');
  {
    const t = await boot({ 'POST /api/sms/numbers': good({ id: 'n9' }, 201), 'DELETE /api/sms/numbers/{id}': good({}, 204) });
    await addPhone(t, '9035550177', 'x');
    t.host.querySelector('#tt-list [data-id="n1"]').click();
    t.q('#tt-sid').value = 'ACrivergate01'; t.q('#tt-tw-save').click();
    await settle();
    eq(t.legacy.n, 0, 'flSms.* and flBilling.subscribe were never called');
    ok(!/flSms\s*\./.test(SRC), 'the file no longer mentions flSms');
    ok(/a\.callX\(method, path, body\)/.test(SRC) && !/\bfetch\s*\(/.test(SRC), 'every setup call goes through flApi.callX; nothing hand-rolls a fetch');

    // a page with no callX at all (an older fl-api.js still cached) reads as "no answer", never a crash
    const doc = createDocument('<body><div id="host"></div></body>');
    const win = { document: doc, console: console, URL: URL, flApi: { authed: () => true },
                  flEntitlements: { list: async () => [{ feature: 'text_tars', status: 'active', seats: 1 }] } };
    win.window = win;
    vm.runInContext(SRC, vm.createContext(win), { filename: 'fl-text-tars.js' });
    await win.FLTextTars.mount(doc.getElementById('host'));
    await settle();
    ok(/No answer from the server, so the phone list could not be loaded/.test(doc.getElementById('host').textContent), 'no callX: the list says there was no answer');
  }

  section('7. the Enable path is untouched');
  {
    const t = await boot({}, { status: 'inactive' });
    ok(/Enable Text-TARS/.test(t.host.innerHTML), 'an inactive add-on still shows Enable');
    eq(t.calls.length, 0, 'and asks the setup routes nothing');
    t.q('#tt-enable').click();
    await settle();
    eq([t.legacy.n, t.calls.length, t.win.location.href], [0, 0, 'https://board.example.test/'], 'switched off: Enable asks the server nothing and the page does not move');
    ok(/not turned on yet/.test(t.text('#tt-enable-msg')) && /Nothing was charged/.test(t.text('#tt-enable-msg')), 'and says nothing was charged');
    ok(/if \(window\.FL_BILLING_LIVE !== true\)/.test(SRC) && /win\.FL_BILLING_LIVE !== true/.test(SRC), 'both browser-side switch checks are still in the file');
    ok(!/FL_BILLING_LIVE\s*=[^=]/.test(SRC), 'and the file never sets the switch');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  CRASH: ' + (e && e.stack || e)); process.exit(1); });
