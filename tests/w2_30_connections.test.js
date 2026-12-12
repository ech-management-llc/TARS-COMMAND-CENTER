'use strict';
/* W2-30 — the Connections tile, run (not grepped) against the mini DOM with a fake API.
   Run:  node tests/w2_30_connections.test.js   (exit code 1 on failure)

     1. The old toggles are gone: no tog(), no 'connections_overlay', no sample roster; nothing says
        "connected" unless the server does.
     2. Sections come from GET /api/connections/status: Google, Text-TARS, allow-list, bank, team, documents.
     3. Google connect follows only a Google sign-in address; disconnect asks first and re-reads.
     4. Allow-list: phones show masked, add posts E.164 to /api/sms/numbers, the full-list 409 reads plainly,
        remove asks first and calls DELETE with the id encoded.
     5. Text-TARS setup card (FLTextTars) is mounted for the owner when not on the plan or not set up; never for
        a member; and this page never switches billing live.
     6. Honest states: signed out, route not deployed (404), no answer, a section missing its database update,
        a sign-in with no business.
     7. Escaping: a label carrying markup is shown as text.
     8. The employee is Iris (screen and learning file), not the earlier name. */
const { loadTile, settle, read, text } = require('./w2_30_tile_harness');

const TILE = 'layers/connections/artifact/index.html';
const MARK = 'GET /api/connections/status';
let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(a === b, msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

const OWNER_ME = { ok: true, status: 200, data: { role: 'owner', tenant_id: 't-1', is_genesis: false } };
const MEMBER_ME = { ok: true, status: 200, data: { role: 'user', tenant_id: 't-1', is_genesis: false } };

function ownerStatus(over) {
  return Object.assign({
    tenant_id: 't-1', db: { ok: true }, agent: { checked: false, reachable: null },
    google: { available: true, connected: true, google_email: 'office@rivergate.example', scopes: ['x'], connected_at: '2026-11-02T10:00:00Z' },
    text_tars: { available: true, entitled: true, configured: true, inbound_number_masked: '***4417' },
    allow_list: { available: true, entitled: true, visible: true, count: 2, max: 10, numbers: [
      { id: 'n-1', label: 'Foreman', phone_masked: '***0101', scope: 'all', principal_is_you: false },
      { id: 'n/2', label: 'Me', phone_masked: '***0202', scope: 'maintenance', principal_is_you: true }] },
    plaid: { available: true, visible: true, env: 'sandbox', items: [
      { id: 'p-1', institution_name: 'Rivergate Credit Union', accounts: 3, needs_review: 2 }], needs_review: 2 },
    documents: { available: true, count: 7 },
    team: { available: true, visible: true, total: 4, active: 3 },
    transactions: { available: true, latest_date: null },
    mail_sender: { configured: false, sending_on: false }, switches: {},
  }, over || {});
}
function responder(status, extra) {
  return function (m, p, b) {
    if (m === 'GET' && p === '/api/connections/status') return status;
    return extra ? extra(m, p, b) : null;
  };
}
const OKS = (d) => ({ ok: true, status: 200, data: d });

(async function main() {
  const src = read(TILE);

  // ── 1 ──
  section('1. the toggles are gone');
  ok(!/function tog\(|onclick="tog/.test(src), 'no tog() handler');
  ok(!/connections_overlay|fl_connections_overlay_v1/.test(src), 'the browser/server overlay is no longer read or written');
  ok(!/STUB_CONNECTIONS/.test(src), 'the sample roster is not fetched');
  ok(!/fl-state\.js/.test(src), 'fl-state.js is no longer loaded (nothing to hydrate)');
  ok(!/onclick=/.test(src), 'no inline event handlers at all');
  ok(!/FL_BILLING_LIVE\s*=/.test(src), 'the page never switches billing live');

  // ── 2 ──
  section('2. owner view from the status route');
  let t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(ownerStatus())) });
  await settle();
  let tx = text(t.doc);
  eq(t.calls[0] && t.calls[0].p, '/api/connections/status', 'the first read is the status route');
  eq(t.calls.map((c) => c.m + ' ' + c.p).join(','), 'GET /api/connections/status,GET /api/team',
    'on load only the status and the owner team list (for "who texts from it") are asked; the setup card is not mounted while Text-TARS is ready');
  ok(/office@rivergate\.example/.test(tx), 'Google shows the connected address');
  ok(/2026/.test(tx), 'Google shows since when');
  ok(!!t.doc.querySelector('[data-act="g-disconnect"]') && !t.doc.querySelector('[data-act="g-connect"]'), 'owner sees Disconnect, not Connect');
  ok(/ending in 4417/.test(tx), 'Text-TARS line shows the last four digits only');
  ok(/2 of 10 phones allowed/.test(tx), 'allow-list count and cap');
  ok(/ending in 0101/.test(tx) && /ending in 0202/.test(tx), 'allowed phones show masked');
  ok(/only maintenance/.test(tx) && /\(you\)/.test(tx), 'per-phone focus and the caller\'s own phone are marked');
  ok(/Rivergate Credit Union/.test(tx) && /3 accounts/.test(tx) && /2 still need a company assigned/.test(tx), 'bank link with its accounts and the ones still to sort');
  ok(/test mode/.test(tx), 'a sandbox bank link says test mode');
  ok(/4 people on the team/.test(tx) && /3 active/.test(tx), 'team count');
  ok(/7 documents on file/.test(tx), 'documents count');
  ok(/Not available yet/.test(tx) && /Zillow/.test(tx), 'outside apps say not available, with no toggle');
  ok(!/CONNECTED/.test(tx), 'no old CONNECTED/OFF chip labels');
  eq(t.doc.querySelectorAll('.chip2').length, 0, 'no toggle chips are drawn');
  ok(/Checked with the server just now/.test(tx), 'the state line says it was checked');
  ok(/Iris/.test(tx) && !/Linc|Bell|Nadia/.test(src), 'Iris is named; the earlier names are gone');

  // RC-3 / ruling A-3: the server refuses every bank action outside sandbox, so a production env is refused, not "on"
  {
    const rt = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(ownerStatus({ plaid: { available: true, visible: true, env: 'production',
      items: [{ id: 'p-1', institution_name: 'Rivergate Credit Union', accounts: 3, needs_review: 0 }], needs_review: 0 } }))) });
    await settle();
    const rtx = text(rt.doc);
    ok(/Live bank links are not turned on: the server refuses every bank action outside test mode/.test(rtx), 'a production Plaid env says live links are refused');
    ok(!/The bank link is in test mode/.test(rtx), 'and not the test-mode line');
    const bankState = Array.from(rt.doc.querySelectorAll('.cst')).filter((e) => /1 bank connected/.test(e.textContent))[0];
    ok(!!bankState && /\boff\b/.test(bankState.getAttribute('class')) && !/\bon\b/.test(bankState.getAttribute('class')), 'the bank card state is drawn as off, not on (' + (bankState && bankState.getAttribute('class')) + ')');
  }

  // opening another tile posts to this site only
  t.doc.querySelector('[data-open="accounts-banking"]').click();
  const post = t.posts.filter((p) => p.msg && p.msg.type === 'tcc:open-layer').pop();
  ok(post && post.msg.layer === 'accounts-banking' && post.origin === 'https://board.test', 'open-layer posts to the page\'s own origin');

  // ── 3 ──
  section('3. Google connect / disconnect');
  const notConn = ownerStatus({ google: { available: true, connected: false } });
  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(notConn), (m, p) => {
    if (p === '/api/oauth/google/start') return OKS({ auth_url: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' });
    return null;
  }) });
  await settle();
  t.doc.querySelector('[data-act="g-connect"]').click();
  await settle();
  ok(t.calls.some((c) => c.m === 'GET' && c.p === '/api/oauth/google/start'), 'Connect asks the server for the consent address');
  eq(t.win.location.href, 'https://accounts.google.com/o/oauth2/v2/auth?x=1', 'the top window goes to Google\'s sign-in page');

  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(notConn), (m, p) => {
    if (p === '/api/oauth/google/start') return OKS({ auth_url: 'https://accounts.google.com.evil.example/auth' });
    return null;
  }) });
  await settle();
  t.doc.querySelector('[data-act="g-connect"]').click();
  await settle();
  eq(t.win.location.href, 'https://board.test/x', 'an address that is not Google\'s is not followed');
  ok(/did not send a Google sign-in address/.test(text(t.doc)), 'and the tile says so');

  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(notConn), (m, p) => {
    if (p === '/api/oauth/google/start') return { ok: false, status: 503, data: { detail: 'Google OAuth is not configured on the server' } };
    return null;
  }) });
  await settle();
  t.doc.querySelector('[data-act="g-connect"]').click();
  await settle();
  ok(/not set up on the server yet/.test(text(t.doc)), '503 reads as not set up on the server');

  let statusReads = 0;
  t = loadTile(TILE, MARK, { me: OWNER_ME, confirm: false, respond: (m, p) => {
    if (p === '/api/connections/status') { statusReads++; return OKS(ownerStatus()); }
    if (p === '/api/oauth/google/disconnect') return { ok: true, status: 204, data: {} };
    return null;
  } });
  await settle();
  t.doc.querySelector('[data-act="g-disconnect"]').click();
  await settle();
  ok(t.confirms.length === 1 && !t.calls.some((c) => c.p === '/api/oauth/google/disconnect'), 'declining the question disconnects nothing');

  statusReads = 0;
  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: (m, p) => {
    if (p === '/api/connections/status') { statusReads++; return OKS(ownerStatus()); }
    if (p === '/api/oauth/google/disconnect') return { ok: true, status: 204, data: {} };
    return null;
  } });
  await settle();
  t.doc.querySelector('[data-act="g-disconnect"]').click();
  await settle();
  ok(t.calls.some((c) => c.m === 'POST' && c.p === '/api/oauth/google/disconnect'), 'confirmed disconnect posts to the server');
  eq(statusReads, 2, 'and the screen re-reads the status afterwards');

  // member: no Google buttons
  t = loadTile(TILE, MARK, { me: MEMBER_ME, respond: responder(OKS(ownerStatus({
    allow_list: { available: true, entitled: true, visible: false },
    plaid: { available: true, visible: false }, team: { available: true, visible: false } }))) });
  await settle();
  tx = text(t.doc);
  ok(!t.doc.querySelector('[data-act="g-disconnect"]') && !t.doc.querySelector('[data-act="g-connect"]'), 'a member gets no Google buttons');
  ok(/Only the account owner can disconnect Google/.test(tx), 'and is told who can');
  ok(/kept by the account owner/.test(tx) && !t.doc.querySelector('[data-act="num-add"]'), 'a member sees no allow-list numbers and no add form');
  ok(/Bank connections are shown to the account owner/.test(tx) && /team list is shown to the account owner/.test(tx), 'bank and team say they are owner-only');
  eq(t.mounts.length, 0, 'no setup card for a member');

  // /api/me not deployed: owner falls back to what the status route shows the owner
  t = loadTile(TILE, MARK, { me: { ok: false, status: 404, data: null }, respond: responder(OKS(ownerStatus())) });
  await settle();
  ok(!!t.doc.querySelector('[data-act="g-disconnect"]'), 'without /api/me the owner is recognised from the owner-only sections');

  // ── 4 ──
  section('4. allow-list add / remove');
  let posted = null;
  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: (m, p, b) => {
    if (p === '/api/connections/status') return OKS(ownerStatus());
    if (m === 'POST' && p === '/api/sms/numbers') { posted = b; return { ok: true, status: 201, data: { id: 'n-3' } }; }
    return null;
  } });
  await settle();
  t.doc.getElementById('num-phone').value = '(555) 010-0303';
  t.doc.getElementById('num-label').value = 'Site lead';
  t.doc.querySelector('[data-act="num-add"]').click();
  await settle();
  ok(posted && posted.phone === '+15550100303' && posted.label === 'Site lead' && posted.scope === 'all', 'add posts the number in E.164 with its label');

  posted = null;
  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: (m, p, b) => {
    if (p === '/api/connections/status') return OKS(ownerStatus());
    if (m === 'POST' && p === '/api/sms/numbers') { posted = b; return null; }
    return null;
  } });
  await settle();
  t.doc.getElementById('num-phone').value = '12';
  t.doc.querySelector('[data-act="num-add"]').click();
  await settle();
  eq(posted, null, 'a number that is too short is not sent');
  ok(/full phone number with its area code/.test(text(t.doc)), 'and the tile asks for the full number');

  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: (m, p) => {
    if (p === '/api/connections/status') return OKS(ownerStatus());
    if (m === 'POST' && p === '/api/sms/numbers') return { ok: false, status: 409, data: { detail: 'the allow-list is full' } };
    return null;
  } });
  await settle();
  t.doc.getElementById('num-phone').value = '+15550100404';
  t.doc.querySelector('[data-act="num-add"]').click();
  await settle();
  ok(/The list is full/.test(text(t.doc)), '409 reads as a full list');

  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(ownerStatus({
    allow_list: { available: true, entitled: true, visible: true, count: 10, max: 10, numbers: [] } }))) });
  await settle();
  ok(t.doc.querySelector('[data-act="num-add"]').disabled, 'at the cap the Add button is disabled');

  let deleted = null;
  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: (m, p) => {
    if (p === '/api/connections/status') return OKS(ownerStatus());
    if (m === 'DELETE') { deleted = p; return { ok: true, status: 204, data: {} }; }
    return null;
  } });
  await settle();
  const rm = t.doc.querySelectorAll('[data-act="num-remove"]');
  rm[1].click();
  await settle();
  eq(deleted, '/api/sms/numbers/n%2F2', 'remove deletes that phone, id encoded');
  ok(/ending in 0202/.test(t.confirms[0] || ''), 'and asked first, naming the phone by its last four digits');

  // ── 5 ──
  section('5. the Text-TARS setup card');
  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(ownerStatus({
    text_tars: { available: true, entitled: false, configured: false, inbound_number_masked: null },
    allow_list: { available: true, entitled: false, detail: 'x' } }))) });
  await settle();
  tx = text(t.doc);
  eq(t.mounts.length, 1, 'not on the plan: the owner gets the setup card');
  ok(t.mounts[0] && t.mounts[0].parentNode && t.mounts[0].parentNode.id === 'tt-host', 'mounted into the Text-TARS section');
  ok(/Not on this account's plan/.test(tx), 'the line says it is not on the plan');
  ok(/no phone can text TARS yet/.test(tx), 'the allow-list says no phone can text yet');

  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(ownerStatus({
    text_tars: { available: true, entitled: true, configured: false, inbound_number_masked: null } }))) });
  await settle();
  eq(t.mounts.length, 1, 'on the plan but not set up: the setup card is mounted');
  ok(/not set up yet/.test(text(t.doc)), 'and the line says the number is not set up');

  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(ownerStatus())) });
  await settle();
  eq(t.mounts.length, 0, 'ready: the setup card waits to be asked for');
  t.doc.querySelector('[data-act="tt-show"]').click();
  await settle();
  eq(t.mounts.length, 1, 'Show the Text-TARS setup mounts it');

  t = loadTile(TILE, MARK, { me: MEMBER_ME, respond: responder(OKS(ownerStatus({
    text_tars: { available: true, entitled: false, configured: false },
    allow_list: { available: true, entitled: false }, plaid: { available: true, visible: false }, team: { available: true, visible: false } }))) });
  await settle();
  eq(t.mounts.length, 0, 'a member never gets the setup card');
  ok(/Ask the account owner/.test(text(t.doc)), 'and is pointed to the owner');

  // ── 6 ──
  section('6. honest states');
  t = loadTile(TILE, MARK, { authed: false });
  await settle();
  eq(t.calls.length, 0, 'signed out: nothing is asked');
  ok(/Sign in to see what your account is connected to/.test(text(t.doc)), 'signed out says so');

  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder({ ok: false, status: 404, data: { detail: 'Not Found' } }) });
  await settle();
  ok(/needs a server update/.test(text(t.doc)), 'route not deployed (404) says the server needs an update');
  eq(t.doc.getElementById('conngrid').innerHTML, '', 'and draws no sections');

  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder({ ok: false, status: 0, data: null }) });
  await settle();
  ok(/No answer from the server/.test(text(t.doc)), 'no answer reads as no answer');
  ok(!t.doc.getElementById('conn-refresh').hidden, 'with a Check again button');

  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder({ ok: false, status: 500, data: null }) });
  await settle();
  ok(/could not be read just now \(error 500\)/.test(text(t.doc)), 'a server error says error, never "nothing connected"');

  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(ownerStatus({
    google: { available: false, state: 'needs_update', detail: 'x' },
    documents: { available: false, state: 'error', detail: 'x' } }))) });
  await settle();
  tx = text(t.doc);
  ok(/needs a database update that has not been applied yet/.test(tx), 'a section missing its database update says so');
  ok(/could not be read just now/.test(tx), 'a section that failed says so');
  ok(/ending in 4417/.test(tx), 'and the other sections still show');

  const genesis = { tenant_id: null, db: { ok: true }, agent: { checked: false },
    google: null, text_tars: null, allow_list: null, plaid: null, documents: null, team: null, transactions: null,
    mail_sender: {}, switches: {}, host: {} };
  t = loadTile(TILE, MARK, { me: { ok: true, status: 200, data: { role: 'genesis', tenant_id: null, is_genesis: true } },
    respond: responder(OKS(genesis)) });
  await settle();
  tx = text(t.doc);
  ok(/not linked to a business account/.test(tx), 'a sign-in with no business says there is nothing to connect');
  eq(t.mounts.length, 0, 'and gets no setup card');
  ok(!t.doc.querySelector('[data-act="g-connect"]'), 'and no Connect button');

  // ── 7 ──
  section('7. escaping');
  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(ownerStatus({
    google: { available: true, connected: true, google_email: '"><img src=x onerror=alert(1)>@x.example' },
    allow_list: { available: true, entitled: true, visible: true, count: 1, max: 10, numbers: [
      { id: '" onclick="x', label: '<script>alert(1)</script>', phone_masked: '***9999', scope: '<b>x</b>' }] } }))) });
  await settle();
  const grid = t.doc.getElementById('conngrid');
  eq(grid.querySelectorAll('img').length, 0, 'an address carrying markup makes no element');
  eq(grid.querySelectorAll('script').length + grid.querySelectorAll('b b').length, 0, 'a label or focus carrying markup makes no element');
  ok(/<script>alert\(1\)<\/script>/.test(text(t.doc)), 'the label shows as text');
  eq(grid.querySelector('[data-act="num-remove"]').getAttribute('data-id'), '" onclick="x', 'an id carrying quotes stays inside its attribute');

  // ── 8 ──
  section('8. the employee is Iris');
  const emp = read('layers/connections/learning/EMPLOYEE.md');
  ok(/^# Iris/.test(emp) && /\*\*Group:\*\* it/.test(emp), 'the learning file names Iris in the it lasso');
  ok(!/Linc/.test(emp), 'the earlier name is gone from the learning file');
  ok(!/live model loads this file/.test(emp), 'it no longer claims the assistant loads it at run time');

  // ── 9 ── review round 1 (C-1/S-1, C-3, C-4, S-2)
  section('9. a staff phone texts as that person, never silently as the owner (C-1, S-1)');
  const ME_U1 = { ok: true, status: 200, data: { role: 'owner', tenant_id: 't-1', is_genesis: false, user_id: 'u-1' } };
  const ROSTER = OKS([
    { id: 'u-1', email: 'owner@rivergate.example', full_name: null, role: 'owner', status: 'active', active: true },
    { id: 'u-2', email: 'pat@rivergate.example', full_name: 'Pat Example', role: 'user', status: 'active', active: true },
    { id: 'u-3', email: 'dana@rivergate.example', full_name: null, role: 'user', status: 'disabled', active: true },
    { id: 'u-4', email: 'lee@rivergate.example', full_name: null, role: 'user', status: 'active', active: false }]);
  function addTile(post, opts) {
    opts = opts || {};
    return loadTile(TILE, MARK, { me: ME_U1, confirm: opts.confirm, respond: (m, p, b) => {
      if (p === '/api/connections/status') return OKS(ownerStatus());
      if (p === '/api/team') return opts.roster || ROSTER;
      if (m === 'POST' && p === '/api/sms/numbers') return post(b);
      return null;
    } });
  }
  ok(!/e\.g\. Foreman/.test(src), 'the add form no longer invites staff labels on an owner phone');
  let bodies = [];
  t = addTile((b) => { bodies.push(b); return { ok: true, status: 201, data: { id: 'n-9' } }; });
  await settle();
  const opts = t.doc.querySelectorAll('#num-who option');
  eq(Array.prototype.map.call(opts, (o) => o.getAttribute('value')).join(','), ',u-2', 'the choice is "Me" plus active team members, without the owner or disabled people');
  ok(/Pat Example/.test(text(t.doc)), 'a member is listed by name');
  ok(/own full access, money figures included/.test(text(t.doc)), 'the form says plainly what a "Me" phone can see');
  t.doc.getElementById('num-phone').value = '+15550100909';
  t.doc.getElementById('num-who').value = 'u-2';
  t.doc.querySelector('[data-act="num-add"]').click();
  await settle();
  eq(bodies.length, 1, 'one registration was sent');
  eq(bodies[0] && bodies[0].principal_user_id, 'u-2', 'a phone added for a team member posts their principal_user_id');
  ok(/texts TARS as Pat Example/.test(t.doc.getElementById('msg-nums').textContent), 'and the confirmation, still on screen after the re-read, names who it texts as');

  bodies = [];
  t = addTile((b) => { bodies.push(b); return { ok: true, status: 201, data: { id: 'n-9' } }; });
  await settle();
  t.doc.getElementById('num-phone').value = '+15550100909';
  t.doc.querySelector('[data-act="num-add"]').click();
  await settle();
  ok(bodies.length === 1 && !('principal_user_id' in bodies[0]), '"Me" sends no principal (the server takes the caller)');

  bodies = [];
  t = addTile((b) => { bodies.push(b); return null; });
  await settle();
  t.doc.getElementById('num-phone').value = '+15550100909';
  t.doc.getElementById('num-who').value = 'u-9';
  t.doc.querySelector('[data-act="num-add"]').click();
  await settle();
  eq(bodies.length, 0, 'a pick that is not on the roster sends nothing (never falls back to the owner)');

  t = addTile(() => null, { roster: { ok: false, status: 403, data: { detail: 'x' } } });
  await settle();
  eq(t.doc.querySelectorAll('#num-who option').length, 1, 'team list unreadable: only "Me" is offered');
  ok(/team list could not be read just now/.test(text(t.doc)), 'and the tile says why');

  bodies = [];
  t = addTile((b) => { bodies.push(b); return { ok: true, status: 201, data: { id: 'n-1' } }; });
  await settle();
  t.doc.getElementById('num-phone').value = '+15550100101';     // ends like the listed "Foreman" phone
  t.doc.getElementById('num-who').value = 'u-2';
  t.doc.querySelector('[data-act="num-add"]').click();
  await settle();
  ok(/ending in 0101 is already on the list/.test(t.confirms[0] || '') && /as Pat Example/.test(t.confirms[0] || ''), 're-adding a listed phone asks first and says who it will text as');
  ok(bodies[0] && bodies[0].label === 'Foreman' && bodies[0].principal_user_id === 'u-2', 're-adding with an empty label keeps the existing label, never null');

  bodies = [];
  t = addTile((b) => { bodies.push(b); return null; }, { confirm: false });
  await settle();
  t.doc.getElementById('num-phone').value = '+15550100101';
  t.doc.querySelector('[data-act="num-add"]').click();
  await settle();
  eq(bodies.length, 0, 'declining the re-add question changes nothing');

  t = addTile(() => ({ ok: false, status: 403, data: { detail: 'you can only register a phone for an active member of your own tenant' } }));
  await settle();
  t.doc.getElementById('num-phone').value = '+15550100909';
  t.doc.getElementById('num-who').value = 'u-2';
  t.doc.querySelector('[data-act="num-add"]').click();
  await settle();
  ok(/only be added for someone on your own team/.test(text(t.doc)), 'the server refusing another person reads plainly');

  section('10. messages survive the re-read (C-3)');
  t = loadTile(TILE, MARK, { me: ME_U1, respond: (m, p) => {
    if (p === '/api/connections/status') return OKS(ownerStatus());
    if (p === '/api/team') return ROSTER;
    if (m === 'DELETE') return { ok: false, status: 404, data: { detail: 'number not found' } };
    return null;
  } });
  await settle();
  t.doc.querySelector('[data-act="num-remove"]').click();
  await settle();
  eq(t.doc.getElementById('msg-nums').textContent, 'That phone was already removed.', 'the already-removed message is still shown after the re-draw');
  t = loadTile(TILE, MARK, { me: ME_U1, respond: (m, p) => {
    if (p === '/api/connections/status') return OKS(ownerStatus());
    if (p === '/api/oauth/google/disconnect') return { ok: false, status: 404, data: {} };
    return null;
  } });
  await settle();
  t.doc.querySelector('[data-act="g-disconnect"]').click();
  await settle();
  eq(t.doc.getElementById('msg-google').textContent, 'Google was already disconnected.', 'the already-disconnected message is still shown after the re-draw');

  section('11. one phone list per screen; the setup card is mounted once (C-4)');
  ok(/\.tt-own-list #tt-nums/.test(src), 'the setup card\'s own phone step is hidden while the tile shows its list');
  let notSetUp = ownerStatus({ text_tars: { available: true, entitled: true, configured: false, inbound_number_masked: null } });
  t = loadTile(TILE, MARK, { me: ME_U1, respond: (m, p) => {
    if (p === '/api/connections/status') return OKS(notSetUp);
    if (p === '/api/team') return ROSTER;
    if (m === 'POST' && p === '/api/sms/numbers') return { ok: true, status: 201, data: { id: 'n-9' } };
    return null;
  } });
  await settle();
  eq(t.mounts.length, 1, 'the setup card is mounted');
  ok(t.mounts[0].className === 'tt-own-list', 'and marked so its phone step is hidden (the tile list is the one shown)');
  t.mounts[0].setAttribute('data-typed', 'kept');
  t.doc.getElementById('num-phone').value = '+15550100909';
  t.doc.querySelector('[data-act="num-add"]').click();
  await settle();
  eq(t.mounts.length, 1, 'adding a phone re-reads the screen without mounting the setup card again');
  ok(t.doc.getElementById('tt-host').firstChild === t.mounts[0] && t.mounts[0].getAttribute('data-typed') === 'kept', 'the same card (and what was typed in it) is moved into the new draw');
  ok(/Add the phones that may text TARS in the next section/.test(text(t.doc)), 'the setup line points to the tile list');

  t = loadTile(TILE, MARK, { me: ME_U1, respond: responder(OKS(ownerStatus({
    text_tars: { available: true, entitled: true, configured: false },
    allow_list: { available: false, state: 'needs_update', detail: 'x' } }))) });
  await settle();
  eq(t.mounts[0] && t.mounts[0].className, '', 'with no tile list (section missing its update), the setup card keeps its own phone step');

  t = loadTile(TILE, MARK, { me: ME_U1, respond: (m, p) => {
    if (p === '/api/connections/status') return OKS(ownerStatus());
    if (p === '/api/team') return ROSTER;
    return null;
  } });
  await settle();
  t.doc.querySelector('[data-act="tt-show"]').click();
  await settle();
  t.doc.getElementById('conn-refresh').click();
  await settle();
  eq(t.mounts.length, 1, 'a card opened with Show is not mounted again on Check again');
  ok(!t.doc.querySelector('[data-act="tt-show"]') && t.doc.getElementById('tt-host').firstChild === t.mounts[0], 'and stays open');

  section('12. server counts are numbers, never markup (S-2)');
  t = loadTile(TILE, MARK, { me: ME_U1, respond: responder(OKS(ownerStatus({
    plaid: { available: true, visible: true, env: 'sandbox', needs_review: '<i>x</i>', items: [
      { institution_name: 'Example Bank', accounts: '<img src=x onerror=alert(1)>', needs_review: '<b>y</b>' }] },
    team: { available: true, visible: true, total: '<u>z</u>', active: '<s>w</s>' },
    documents: { available: true, count: '<img src=y>' },
    allow_list: { available: true, entitled: true, visible: true, count: 0, max: '<em>m</em>', numbers: [] } }))) });
  await settle();
  const g2 = t.doc.getElementById('conngrid');
  eq(g2.querySelectorAll('img').length + g2.querySelectorAll('i').length + g2.querySelectorAll('u').length
    + g2.querySelectorAll('s').length + g2.querySelectorAll('em').length + g2.querySelectorAll('.crow b b').length, 0,
    'string counts make no element');

  console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
