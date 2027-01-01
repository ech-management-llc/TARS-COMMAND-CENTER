#!/usr/bin/env node
/* tests/w5_08_invite_email.test.js — W5-08: the Team & Access screen says whether an invitation email went out.

   Plain node, no dependencies, no network:   node tests/w5_08_invite_email.test.js     (exit 1 on any failure)

   The tile's inline script runs in a vm over tests/mini_dom.js (the tests/team_access.test.js way), with fake
   shared helpers (flApi, flTeam, flEntities, flAuth). Made-up data only (the fictitious "Rivergate" set).

   What it proves:
     1  Add person, invite_email sent: "An invitation email went to <email>." and no link row; redirected adds
        "(test copy redirected)"
     2  not sent: today's honest "No invitation email is sent yet — send them the link below…" stays, the link row
        stays, plus the plain reason (off = "email is not turned on yet"; every known state has its words; an
        unknown state says "no reason given"); an older server (no invite_email) keeps today's text alone
     3  the server's own text never reaches markup: a message or a state carrying <img onerror> renders as nothing
        but this page's words; an email with markup in it is escaped
     4  the "Send invitation email" button is absent while GET /api/connections/status says sending_on false (or
        does not answer), present when it says true — for members only (not owners, not removed people)
     5  pressing it calls POST /api/team/{id}/invite-email through the shared helper (callX), says the answer
        in plain words (sent / duplicate), and a refusal in the page's refusal words */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument } = require('./mini_dom');
const H = require('./_html_scan');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'layers', 'team-access', 'artifact', 'index.html'), 'utf8');
const BODY = HTML.slice(HTML.indexOf('<body>') + 6, HTML.indexOf('<script', HTML.indexOf('<body>')));
const SCRIPT = (() => {
  const bodies = H.inlineScriptBodies(HTML);
  const last = bodies.length ? bodies[bodies.length - 1] : null;
  if (!last || last.indexOf('flTeam') < 0) throw new Error('no inline tile script found');
  return last;
})();

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function section(t) { console.log(t); }

const OWNER = '00000000-0000-4000-8000-0000000000a1';
const MEMBER = '00000000-0000-4000-8000-0000000000a2';
const GONE = '00000000-0000-4000-8000-0000000000a3';
const clone = (x) => JSON.parse(JSON.stringify(x));
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };

function mount(opts) {
  opts = opts || {};
  const S = {
    roster: [
      { id: OWNER, email: 'owner@rivergate.test', full_name: 'Olive Owner', role: 'owner', status: 'active', active: true },
      { id: MEMBER, email: 'member@rivergate.test', full_name: 'Sam Rivers', role: 'user', status: 'invited', active: true },
      { id: GONE, email: 'gone@rivergate.test', full_name: null, role: 'user', status: 'disabled', active: false },
    ],
    status: opts.status === undefined ? { ok: true, status: 200, data: { mail_sender: { configured: true, sending_on: false } } } : opts.status,
    inviteEmail: opts.inviteEmail,          // the invite answer's invite_email (undefined = an older server)
    resend: opts.resend || { ok: true, status: 202, data: { user_id: MEMBER, invite_email: { sent: true, state: 'sent', redirected: false, message: 'x' } } },
    calls: [],
  };
  const okr = (data, status) => ({ ok: true, status: status || 200, data });
  const call = (name, args, make) => { S.calls.push({ name, args }); return Promise.resolve().then(make); };
  const flTeam = {
    roster: () => call('roster', [], () => okr(clone(S.roster))),
    entities: (id) => call('entities', [id], () => okr({ user_id: id, entities: [], sees_all: false })),
    capabilities: (id) => call('capabilities', [id], () => okr({ user_id: id, capabilities: [], implicit_all: id === OWNER })),
    invite: (email, codes, level) => call('invite', [email, codes, level], () => {
      const body = { status: 'invited', user_id: '00000000-0000-4000-8000-0000000000b1', account: 'created', results: [], full_name_set: false };
      if (S.inviteEmail !== undefined) body.invite_email = S.inviteEmail;
      return okr(body, 201);
    }),
    history: () => call('history', [], () => okr({ events: [], has_more: false, next_before: null, covers: [], not_covered: [] })),
  };
  const flApi = {
    authed: () => true,
    authExpired: () => false,
    callX: (method, p, body) => call('callX', [method, p, body], () => {
      if (method === 'GET' && p === '/api/connections/status') {
        if (S.status === 'reject') throw new Error('network');
        return S.status;
      }
      if (method === 'POST' && /^\/api\/team\/[^/]+\/invite-email$/.test(p)) return S.resend;
      return { ok: false, status: 404, data: { detail: 'Not Found' } };
    }),
  };
  const flEntities = { listX: () => call('companies', [], () => okr([{ code: 'RIV_A', name: 'Rivergate Holdings LLC' }])) };
  const doc = createDocument(BODY);
  const win = {
    document: doc, console, URL, navigator: {},
    location: { href: 'https://board.example.test/layers/team-access/artifact/index.html' },
    setTimeout, clearTimeout, performance: { now: () => Date.now() }, confirm: () => true,
    flApi, flTeam, flEntities, flAuth: { email: () => 'owner@rivergate.test' },
  };
  win.window = win;
  vm.runInContext(SCRIPT, vm.createContext(win), { filename: 'team-access-inline.js' });
  return { S, doc, win };
}

async function addPerson(t, email) {
  t.doc.getElementById('ta-add-email').value = email || 'new@rivergate.test';
  t.doc.getElementById('ta-add').click();
  await flush();
  return t.doc.getElementById('ta-add-msg');
}
const text = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();

(async function main() {
  section('1. sent: the email is named, and no link is needed');
  {
    const t = mount({ inviteEmail: { sent: true, state: 'sent', redirected: false, message: 'The email was sent.' } });
    await flush();
    const msg = await addPerson(t);
    ok(text(msg).indexOf('An invitation email went to new@rivergate.test.') >= 0, 'says the email went: ' + text(msg));
    ok(text(msg).indexOf('No invitation email') < 0, 'does not also say none was sent');
    ok(!t.doc.getElementById('ta-add-link'), 'no link row when the email went out');
    ok(text(msg).indexOf('test copy redirected') < 0, 'no redirect note when not redirected');
    const r = mount({ inviteEmail: { sent: true, state: 'sent', redirected: true, message: 'x' } });
    await flush();
    const m2 = await addPerson(r);
    ok(text(m2).indexOf('An invitation email went to new@rivergate.test. (test copy redirected)') >= 0, 'redirected says so: ' + text(m2));
  }

  section('2. not sent: today\'s honest text, the link, and the plain reason');
  {
    const want = {
      off: 'email is not turned on yet',
      feature_off: 'invitation emails are not turned on yet',
      no_key: 'email is not set up yet',
      no_from: 'email is not set up yet',
      no_db: 'email needs a database update first',
      duplicate: 'an invitation email already went out, or may have, in the last hour',
      broker_off: 'outside sending is switched off',
      failed: 'the email did not go through',
      no_link: 'the sign-in link could not be made',
      not_new_account: 'they already had an account',
      something_new: 'no reason given',
    };
    for (const state of Object.keys(want)) {
      const t = mount({ inviteEmail: { sent: false, state, redirected: false, message: 'server words' } });
      await flush();
      const msg = await addPerson(t);
      const s = text(msg);
      ok(s.indexOf('No invitation email is sent yet — send them the link below') >= 0, state + ': keeps today\'s text');
      ok(s.indexOf('(No email went out: ' + want[state] + '.)') >= 0, state + ': the reason "' + want[state] + '" — got: ' + s);
      ok(!!t.doc.getElementById('ta-add-link'), state + ': the link row is shown');
      ok(s.indexOf('server words') < 0, state + ': the server\'s message is not echoed');
    }
    const old = mount({});
    await flush();
    const m = await addPerson(old);
    ok(text(m).indexOf('No invitation email is sent yet') >= 0 && text(m).indexOf('No email went out') < 0,
      'an older server (no invite_email) keeps today\'s text alone');
  }

  section('3. no server text reaches markup');
  {
    const evil = '<img src=x onerror="window.PWNED=1">';
    const t = mount({ inviteEmail: { sent: false, state: evil, redirected: false, message: evil } });
    await flush();
    const msg = await addPerson(t, 'a<b>x</b>@rivergate.test');
    ok(!msg.querySelector('img'), 'no element from a hostile state or message');
    ok(text(msg).indexOf('no reason given') >= 0, 'an unknown state is said in the page\'s words');
    ok(!msg.querySelector('b') || Array.from(msg.querySelectorAll('b')).every((b) => b.textContent === 'Forgot password?'),
      'the email\'s markup is escaped');
    const s = mount({ inviteEmail: { sent: true, state: 'sent', redirected: 'yes', message: evil } });
    await flush();
    const m2 = await addPerson(s, 'x"<i>y</i>@rivergate.test');
    ok(!m2.querySelector('img') && !m2.querySelector('i'), 'a sent line escapes the email');
    ok(text(m2).indexOf('test copy redirected') < 0, 'redirected must be exactly true');
    // static: the tile never reads the server's `message` for invite_email
    ok(!/ie\.message|invite_email\.message/.test(SCRIPT), 'the tile never shows invite_email.message');
  }

  section('4. the resend button follows the server\'s mail switch');
  {
    const off = mount({});
    await flush();
    ok(!off.doc.querySelector('[data-invite-email]'), 'absent while sending_on is false');
    ok(off.S.calls.some((c) => c.name === 'callX' && c.args[0] === 'GET' && c.args[1] === '/api/connections/status'),
      'the switch is read through the shared helper');
    const missing = mount({ status: { ok: false, status: 404, data: { detail: 'Not Found' } } });
    await flush();
    ok(!missing.doc.querySelector('[data-invite-email]'), 'absent when the status cannot be read');
    const rej = mount({ status: 'reject' });
    await flush();
    ok(!rej.doc.querySelector('[data-invite-email]'), 'absent when the status read fails');
    const truthy = mount({ status: { ok: true, status: 200, data: { mail_sender: { sending_on: 'true' } } } });
    await flush();
    ok(!truthy.doc.querySelector('[data-invite-email]'), 'absent unless sending_on is exactly true');
    // RC-2: mail sending on but invitation emails off (or no Postmark key): the server refuses every send with
    // feature_off / no_key, so the button would be a dead control
    const INV_ON = { invite_email_enabled: { on: true, declared: true } };
    const invOff = mount({ status: { ok: true, status: 200, data: { mail_sender: { configured: true, sending_on: true }, switches: { invite_email_enabled: { on: false, declared: true } } } } });
    await flush();
    ok(!invOff.doc.querySelector('[data-invite-email]'), 'absent when invite_email_enabled is off, even with mail sending on');
    const noSw = mount({ status: { ok: true, status: 200, data: { mail_sender: { configured: true, sending_on: true } } } });
    await flush();
    ok(!noSw.doc.querySelector('[data-invite-email]'), 'absent when the answer carries no switches block');
    const noKey = mount({ status: { ok: true, status: 200, data: { mail_sender: { configured: false, sending_on: true }, switches: INV_ON } } });
    await flush();
    ok(!noKey.doc.querySelector('[data-invite-email]'), 'absent when no mail key is configured');
    const on = mount({ status: { ok: true, status: 200, data: { mail_sender: { configured: true, sending_on: true }, switches: INV_ON } } });
    await flush();
    const btns = Array.from(on.doc.querySelectorAll('[data-invite-email]'));
    ok(btns.length === 1 && btns[0].getAttribute('data-invite-email') === MEMBER, 'one button, on the member row only: ' + btns.length);
    ok(btns[0] && btns[0].textContent === 'Send invitation email', 'its words');
  }

  section('5. pressing it sends through the shared helper and says the answer');
  {
    const on = { ok: true, status: 200, data: { mail_sender: { configured: true, sending_on: true }, switches: { invite_email_enabled: { on: true, declared: true } } } };
    const t = mount({ status: on });
    await flush();
    t.doc.querySelector('[data-invite-email]').click();
    await flush();
    const post = t.S.calls.find((c) => c.name === 'callX' && c.args[0] === 'POST');
    ok(post && post.args[1] === '/api/team/' + MEMBER + '/invite-email', 'POST /api/team/{id}/invite-email via callX');
    const box = t.doc.getElementById('ta-invite-msg');
    ok(text(box) === 'An invitation email went to member@rivergate.test.', 'sent: ' + text(box));

    const d = mount({ status: on, resend: { ok: true, status: 200, data: { invite_email: { sent: false, state: 'duplicate', message: '<b>x</b>' } } } });
    await flush();
    d.doc.querySelector('[data-invite-email]').click();
    await flush();
    const b2 = d.doc.getElementById('ta-invite-msg');
    ok(text(b2) === 'No invitation email was sent to Sam Rivers (an invitation email already went out, or may have, in the last hour).', 'duplicate: ' + text(b2));
    ok(!b2.querySelector('b'), 'the server message is not rendered');

    const r = mount({ status: on, resend: { ok: false, status: 409, data: { detail: 'that account is disabled — re-invite it first' } } });
    await flush();
    r.doc.querySelector('[data-invite-email]').click();
    await flush();
    const b3 = r.doc.getElementById('ta-invite-msg');
    ok(text(b3).indexOf('Refused.') === 0 && text(b3).indexOf('removed from this account') > 0, 'a refusal in plain words: ' + text(b3));
  }

  console.log('w5_08_invite_email: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
