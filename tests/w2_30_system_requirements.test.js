'use strict';
/* W2-30 — the System Requirements tile, run against the mini DOM with a fake API.
   Run:  node tests/w2_30_system_requirements.test.js   (exit code 1 on failure)

     1. Platform ("Host") rows are drawn only for the platform account (the status answer's genesis-only host
        block, or /api/me is_genesis); a Tenant-Owner, a member and a signed-out visitor see only their own rows.
     2. Your rows read GET /api/connections/status: bank links (test mode vs real), documents count (0 is
        "nothing uploaded yet", not connected), Google, Text-TARS (not on plan / not set up / ready).
     3. Platform rows come from the host block (keys present, Stripe mode, Plaid environment), never written in.
     4. Route not deployed (404): the older reads stand in, status-carrying — telephony 200 / 404 / 403 each read
        differently (the old check could never say connected), documents and bank links counted — and a sign-in
        with no business asks nothing (TD-159).
     5. Stale copy is gone (the past Plaid date, the manifest file name, "per manifest").
     6. Google connect follows only Google's sign-in page; the buttons are the owner's only.
     7. Honest states: signed out asks nothing; an error says so instead of "not connected". */
const { loadTile, settle, read, text } = require('./w2_30_tile_harness');

const TILE = 'layers/system-requirements/artifact/index.html';
const MARK = 'GET /api/connections/status';
let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(a === b, msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const OKS = (d) => ({ ok: true, status: 200, data: d });

const OWNER_ME = OKS({ role: 'owner', tenant_id: 't-1', is_genesis: false });
const MEMBER_ME = OKS({ role: 'user', tenant_id: 't-1', is_genesis: false });
const GENESIS_ME = OKS({ role: 'genesis', tenant_id: null, is_genesis: true });

function tenantStatus(over) {
  return Object.assign({
    tenant_id: 't-1', db: { ok: true }, agent: { checked: false, reachable: null },
    google: { available: true, connected: false },
    text_tars: { available: true, entitled: false, configured: false, inbound_number_masked: null },
    allow_list: { available: true, entitled: false },
    plaid: { available: true, visible: true, env: 'sandbox', items: [] , needs_review: 0 },
    documents: { available: true, count: 0 },
    team: { available: true, visible: true, total: 1, active: 1 },
    transactions: { available: true, latest_date: null },
    mail_sender: { configured: false, sending_on: false }, switches: {},
  }, over || {});
}
function genesisStatus(host) {
  return { tenant_id: null, db: { ok: true }, agent: { checked: true, reachable: true },
    google: null, text_tars: null, allow_list: null, plaid: null, documents: null, team: null, transactions: null,
    mail_sender: { configured: true, sending_on: false }, switches: {},
    host: Object.assign({ plaid_env: 'sandbox', anthropic_key_set: true, mail_key_set: true, stripe_mode: 'test',
      stripe_webhook_secret_set: false, twilio_platform_set: false, sms_encryption_key_set: true, sms_signing_key_set: false,
      google_oauth_set: false, signup_code_set: true, security_switches: {} }, host || {}) };
}
function responder(status, extra) {
  return function (m, p, b) {
    if (m === 'GET' && p === '/api/connections/status') return status;
    return extra ? extra(m, p, b) : null;
  };
}
// the row whose name matches, as text
function rowText(doc, name) {
  const rows = doc.querySelectorAll('.sr-row');
  for (let i = 0; i < rows.length; i++) {
    const nm = rows[i].querySelector('.sr-nm');
    if (nm && nm.textContent.indexOf(name) >= 0) return rows[i].textContent.replace(/\s+/g, ' ');
  }
  return null;
}
function rowIcon(doc, name) {
  const rows = doc.querySelectorAll('.sr-row');
  for (let i = 0; i < rows.length; i++) {
    const nm = rows[i].querySelector('.sr-nm');
    if (nm && nm.textContent.indexOf(name) >= 0) return rows[i].querySelector('.sr-st').textContent;
  }
  return null;
}
const HOST_NAMES = ['Supabase', 'Fly.io', 'GitHub', 'Google Workspace', 'Password manager', 'Stripe'];

(async function main() {
  const src = read(TILE);

  // ── 5 (static) ──
  section('5. stale copy is gone');
  ok(!/Nov 19/.test(src), 'no past Plaid production date');
  ok(!/FL_SYSTEM_REQUIREMENTS_MANIFEST/.test(src), 'no manifest file name on the screen');
  ok(!/per manifest|checked live/.test(src), 'no "per manifest" / "checked live" developer tags');
  ok(!/config\/tenant\.json/.test(src), 'the bank row no longer reads the shared static file');
  ok(!/flSms\.getTelephony/.test(src), 'the Twilio check no longer uses the legacy call() helper');
  ok(!/onclick=/.test(src), 'no inline event handlers');

  // ── 1 ──
  section('1. platform rows only for the platform account');
  let t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(tenantStatus())) });
  await settle();
  let tx = text(t.doc);
  HOST_NAMES.forEach((n) => ok(tx.indexOf(n) < 0, 'Tenant-Owner does not see the "' + n + '" row'));
  eq(t.doc.querySelectorAll('.sr-who-host').length, 0, 'no Host badge for a Tenant-Owner');
  eq(t.doc.querySelectorAll('.sr-tier').length, 1, 'one tier: what you connect');
  eq(t.calls.length, 1, 'one read: the status route');

  t = loadTile(TILE, MARK, { me: MEMBER_ME, respond: responder(OKS(tenantStatus({ plaid: { available: true, visible: false } }))) });
  await settle();
  ok(text(t.doc).indexOf('Supabase') < 0, 'a member does not see platform rows');
  ok(/only the account owner can see bank connections/.test(rowText(t.doc, 'Your bank')), 'a member is told the bank row is the owner\'s');

  t = loadTile(TILE, MARK, { authed: false });
  await settle();
  tx = text(t.doc);
  eq(t.calls.length, 0, 'signed out: nothing is asked');
  ok(tx.indexOf('Supabase') < 0, 'signed out: no platform rows');
  ok(/sign in to check/.test(rowText(t.doc, 'Your bank')), 'signed out: your rows say sign in to check');
  ok(/sign in to see/.test(t.doc.getElementById('sr-mode').textContent), 'signed out: the mode line says so');

  t = loadTile(TILE, MARK, { me: GENESIS_ME, respond: responder(OKS(genesisStatus())) });
  await settle();
  tx = text(t.doc);
  HOST_NAMES.forEach((n) => ok(tx.indexOf(n) >= 0, 'the platform account sees the "' + n + '" row'));
  ok(/not linked to a business account/.test(rowText(t.doc, 'Your bank')), 'the platform account\'s own rows say no business is linked');

  // ── 3 ──
  section('3. platform rows from the host block');
  ok(/key is set on the server/.test(rowText(t.doc, 'Anthropic')) && rowIcon(t.doc, 'Anthropic') === '✅', 'AI key present reads connected');
  ok(/test mode: no real charges/.test(rowText(t.doc, 'Stripe')) && rowIcon(t.doc, 'Stripe') === '🟡', 'Stripe test mode reads partial');
  ok(/test mode \(sandbox\)/.test(rowText(t.doc, 'Bank platform')), 'Plaid sandbox reads test mode');
  ok(/key set, sending is switched off/.test(rowText(t.doc, 'Email sender')), 'mail key set but sending off reads partial');
  ok(/not set up on the server/.test(rowText(t.doc, 'Google sign-in for customers')) && rowIcon(t.doc, 'Google sign-in for customers') === '⛔', 'Google OAuth missing reads not connected');
  ok(/only some texting keys are set/.test(rowText(t.doc, 'Texting platform')), 'one of two texting keys reads partial');
  ok(/answered just now/.test(rowText(t.doc, 'AI assistant service')), 'the assistant check answered');
  ok(/we can't check this from here/.test(rowText(t.doc, 'GitHub')) && rowIcon(t.doc, 'GitHub') === '❔', 'GitHub says we cannot check it, no written-in status');

  t = loadTile(TILE, MARK, { me: GENESIS_ME, respond: responder(OKS(genesisStatus({ stripe_mode: 'live', plaid_env: 'production', anthropic_key_set: false }))) });
  await settle();
  // RC-3 / ruling A-3: the server refuses every Plaid call outside sandbox, so production is refused, never "real bank accounts"
  ok(/live mode/.test(rowText(t.doc, 'Stripe')), 'live Stripe reads as such');
  ok(/refused: live bank links are not turned on/.test(rowText(t.doc, 'Bank platform')) && !/real bank accounts/.test(rowText(t.doc, 'Bank platform')), 'production Plaid reads as refused, not live: ' + rowText(t.doc, 'Bank platform'));
  eq(rowIcon(t.doc, 'Bank platform'), '⛔', 'and is not shown as working');
  ok(/no key on the server/.test(rowText(t.doc, 'Anthropic')), 'a missing AI key reads not connected');

  // ── 2 ──
  section('2. your rows from the status route');
  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(tenantStatus())) });
  await settle();
  ok(/no bank connected yet/.test(rowText(t.doc, 'Your bank')) && rowIcon(t.doc, 'Your bank') === '⛔', 'no bank links: not connected');
  ok(/nothing uploaded yet/.test(rowText(t.doc, 'Your documents')) && rowIcon(t.doc, 'Your documents') === '🟡', '0 documents is not "connected"');
  ok(/not on your plan/.test(rowText(t.doc, 'Text-TARS')) && rowIcon(t.doc, 'Text-TARS') === '⚪', 'Text-TARS not on plan: optional');
  ok(/we can't check this from here yet/.test(rowText(t.doc, 'RentRedi')), 'rent data says it cannot be checked');
  ok(!!t.doc.querySelector('[data-open="accounts-banking"]'), 'an unconnected bank links to Accounts & Banking');

  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(tenantStatus({
    plaid: { available: true, visible: true, env: 'sandbox', needs_review: 1, items: [
      { institution_name: 'Rivergate Credit Union', accounts: 2, needs_review: 1 }, { institution_name: 'Example Bank', accounts: 1, needs_review: 0 }] },
    documents: { available: true, count: 5 },
    google: { available: true, connected: true, google_email: 'office@rivergate.example' },
    text_tars: { available: true, entitled: true, configured: true, inbound_number_masked: '***4417' } }))) });
  await settle();
  const bank = rowText(t.doc, 'Your bank');
  ok(/2 banks connected, 3 accounts/.test(bank) && /1 still need a company assigned/.test(bank) && /test mode/.test(bank), 'bank links counted, sorting owed, test mode said: ' + bank);
  eq(rowIcon(t.doc, 'Your bank'), '🟡', 'a sandbox bank link is partial, not connected');
  ok(/5 documents on file/.test(rowText(t.doc, 'Your documents')) && rowIcon(t.doc, 'Your documents') === '✅', 'documents counted');
  ok(/connected as office@rivergate\.example/.test(rowText(t.doc, 'Google')), 'Google shows the address');
  ok(/ending in 4417/.test(rowText(t.doc, 'Text-TARS')) && rowIcon(t.doc, 'Text-TARS') === '✅', 'Text-TARS ready shows the last four digits');

  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(tenantStatus({
    plaid: { available: true, visible: true, env: 'production', items: [{ institution_name: 'Example Bank', accounts: 1, needs_review: 0 }] },
    text_tars: { available: true, entitled: true, configured: false } }))) });
  await settle();
  // RC-3 / ruling A-3: a production env is refused by the server, so the link does not update: not connected
  eq(rowIcon(t.doc, 'Your bank'), '⛔', 'a production bank link (refused by the server) is not shown as connected');
  ok(/refused: live bank links are not turned on/.test(rowText(t.doc, 'Your bank')), 'and says why: ' + rowText(t.doc, 'Your bank'));
  ok(/not set up yet/.test(rowText(t.doc, 'Text-TARS')) && rowIcon(t.doc, 'Text-TARS') === '🟡', 'Text-TARS on plan, not set up: partial');

  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(tenantStatus({
    documents: { available: false, state: 'needs_update', detail: 'x' } }))) });
  await settle();
  ok(/needs a database update/.test(rowText(t.doc, 'Your documents')) && rowIcon(t.doc, 'Your documents') === '❔', 'a section missing its update says so, status unknown');

  // ── 4 ──
  section('4. route not deployed: the older reads, status-carrying (and TD-159)');
  function legacy(tel, me, extra) {
    return loadTile(TILE, MARK, { me: me, respond: (m, p) => {
      if (p === '/api/connections/status') return { ok: false, status: 404, data: { detail: 'Not Found' } };
      if (p === '/api/sms/telephony') return tel;
      if (p === '/api/oauth/google/status') return OKS({ connected: false });
      if (p === '/plaid/items') return OKS([{ institution_name: 'Example Bank', accounts: [{ attribution: 'needs_review' }, { attribution: 'in_scope' }] }]);
      if (p === '/api/documents') return OKS([{ id: 1 }, { id: 2 }]);
      return extra ? extra(m, p) : null;
    } });
  }
  t = legacy(OKS({ twilio_account_sid: 'AC00', token_set: true, inbound_number: '+15550104417' }), OWNER_ME);
  await settle();
  ok(/ending in 4417/.test(rowText(t.doc, 'Text-TARS')) && rowIcon(t.doc, 'Text-TARS') === '✅', 'a configured Twilio now reads connected (field names twilio_account_sid + token_set)');
  ok(/2 documents on file/.test(rowText(t.doc, 'Your documents')), 'documents counted from the list');
  ok(/1 bank connected, 2 accounts/.test(rowText(t.doc, 'Your bank')) && /1 still need/.test(rowText(t.doc, 'Your bank')), 'bank links from /plaid/items');
  ok(/can't tell yet whether this is test mode/.test(rowText(t.doc, 'Your bank')), 'without the server\'s environment the bank row does not claim real money');
  ok(text(t.doc).indexOf('Supabase') < 0, 'still no platform rows for an owner');

  t = legacy(OKS({ twilio_account_sid: 'AC00', token_set: false, inbound_number: '+15550104417' }), OWNER_ME);
  await settle();
  ok(/not set up yet/.test(rowText(t.doc, 'Text-TARS')), 'a Twilio row with no token is not "connected"');
  t = legacy({ ok: false, status: 404, data: { detail: 'no telephony configured' } }, OWNER_ME);
  await settle();
  ok(/not set up yet/.test(rowText(t.doc, 'Text-TARS')), 'telephony 404: on the plan, not set up');
  t = legacy({ ok: false, status: 403, data: { detail: 'text_tars not active' } }, OWNER_ME);
  await settle();
  ok(/not on your plan/.test(rowText(t.doc, 'Text-TARS')), 'telephony 403: not on the plan');
  t = legacy({ ok: false, status: 0, data: null }, OWNER_ME);
  await settle();
  ok(/could not be read just now/.test(rowText(t.doc, 'Text-TARS')), 'telephony with no answer: could not be read, never "not set up"');

  t = legacy(OKS({}), GENESIS_ME);
  await settle();
  ok(!t.calls.some((c) => c.p === '/api/sms/telephony'), 'TD-159: the platform account is never sent to the telephony route');
  eq(t.calls.length, 1, 'TD-159: nothing beyond the status read is asked for a sign-in with no business');
  ok(text(t.doc).indexOf('Supabase') >= 0, 'the platform account still sees its platform rows');
  ok(/we can't check this yet/.test(rowText(t.doc, 'Anthropic')), 'without the host block, platform rows say they cannot be checked');

  t = legacy(OKS({}), OKS({ role: '', tenant_id: null, is_genesis: false }));
  await settle();
  ok(!t.calls.some((c) => c.p === '/api/sms/telephony'), 'TD-159: an account with no business is not probed either');

  // C-2: /api/me ships with the status route, so in a real deploy both are 404 together. TD-159 must hold then too.
  const ME_404 = { ok: false, status: 404, data: { detail: 'Not Found' } };
  const DOCS3 = OKS([{ id: 1 }, { id: 2 }, { id: 3 }]);
  const TEL_403 = { ok: false, status: 403, data: { detail: 'text_tars not active' } };
  function legacyNoMe(team) {
    return loadTile(TILE, MARK, { me: ME_404, respond: (m, p) => {
      if (p === '/api/connections/status') return { ok: false, status: 404, data: { detail: 'Not Found' } };
      if (p === '/api/team') return team;
      if (p === '/api/sms/telephony') return TEL_403;
      if (p === '/api/oauth/google/status') return OKS({ connected: false });
      if (p === '/plaid/items') return OKS([]);
      if (p === '/api/documents') return DOCS3;
      return null;
    } });
  }
  t = legacyNoMe({ ok: false, status: 400, data: { detail: 'genesis must specify tenant_id' } });
  await settle();
  eq(t.calls.map((c) => c.p).join(','), '/api/connections/status,/api/team', 'C-2: with /api/me also 404, the platform account is told apart by the roster and nothing else is asked');
  ok(!/documents on file/.test(rowText(t.doc, 'Your documents')), 'C-2: the platform account gets no cross-customer document count');
  ok(/not linked to a business account/.test(rowText(t.doc, 'Text-TARS')), 'C-2: its Text-TARS row says no business, not "not on your plan"');
  ok(text(t.doc).indexOf('Supabase') >= 0, 'C-2: and it still sees its platform rows');

  t = legacyNoMe({ ok: false, status: 409, data: { detail: 'your account has no tenant yet' } });
  await settle();
  eq(t.calls.length, 2, 'C-2: an owner with no business (409) is not probed either');

  t = legacyNoMe({ ok: false, status: 403, data: { detail: 'only a tenant-owner or genesis can manage team members' } });
  await settle();
  ok(!t.calls.some((c) => c.p === '/api/sms/telephony'), 'C-2: a team member is not sent to the telephony route (it checks their own plan)');
  ok(/only the account owner can check this here/.test(rowText(t.doc, 'Text-TARS')) && !/not on your plan/.test(rowText(t.doc, 'Text-TARS')), 'C-2: a member is told the Text-TARS row is the owner\'s, never "not on your plan"');
  ok(/3 documents on file/.test(rowText(t.doc, 'Your documents')), 'C-2: a member\'s own reads still run');
  eq(t.doc.querySelectorAll('[data-gact]').length, 0, 'C-2: a member gets no Google buttons');

  t = legacyNoMe(OKS([{ id: 'u-1', email: 'owner@rivergate.example', role: 'owner' }]));
  await settle();
  ok(t.calls.some((c) => c.p === '/api/sms/telephony'), 'C-2: an owner (roster 200) is still checked for Text-TARS');
  ok(/not on your plan/.test(rowText(t.doc, 'Text-TARS')), 'C-2: and the owner\'s 403 reads not on the plan');
  ok(text(t.doc).indexOf('Supabase') < 0, 'C-2: an owner sees no platform rows');

  t = legacyNoMe({ ok: false, status: 0, data: null });
  await settle();
  eq(t.calls.length, 2, 'C-2: when nobody can tell who is signed in, nothing is probed');
  ok(/could not be read just now/.test(rowText(t.doc, 'Your documents')) && rowIcon(t.doc, 'Your documents') === '❔', 'C-2: and the rows say they could not be read');

  // ── 6 ──
  section('6. Google connect is the owner\'s, and goes only to Google');
  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(tenantStatus()), (m, p) => {
    if (p === '/api/oauth/google/start') return OKS({ auth_url: 'https://accounts.google.com/o/oauth2/v2/auth?s=1' });
    return null;
  }) });
  await settle();
  t.doc.querySelector('[data-gact="connect"]').click();
  await settle();
  eq(t.win.location.href, 'https://accounts.google.com/o/oauth2/v2/auth?s=1', 'Connect goes to Google\'s sign-in page');

  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(tenantStatus()), (m, p) => {
    if (p === '/api/oauth/google/start') return OKS({ auth_url: 'https://evil.example/accounts.google.com' });
    return null;
  }) });
  await settle();
  t.doc.querySelector('[data-gact="connect"]').click();
  await settle();
  eq(t.win.location.href, 'https://board.test/x', 'a non-Google address is not followed');

  t = loadTile(TILE, MARK, { me: MEMBER_ME, respond: responder(OKS(tenantStatus({ plaid: { available: true, visible: false } }))) });
  await settle();
  eq(t.doc.querySelectorAll('[data-gact]').length, 0, 'a member gets no Google buttons');

  let reads = 0;
  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: (m, p) => {
    if (p === '/api/connections/status') { reads++; return OKS(tenantStatus({ google: { available: true, connected: true, google_email: 'a@b.example' } })); }
    if (p === '/api/oauth/google/disconnect') return { ok: true, status: 204, data: {} };
    return null;
  } });
  await settle();
  t.doc.querySelector('[data-gact="disconnect"]').click();
  await settle();
  ok(t.confirms.length === 1 && t.calls.some((c) => c.m === 'POST' && c.p === '/api/oauth/google/disconnect'), 'Disconnect asks, then posts');
  eq(reads, 2, 'and re-reads the status');

  // ── 7 ──
  section('7. errors say so');
  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder({ ok: false, status: 500, data: null }) });
  await settle();
  ok(/could not be checked just now/.test(rowText(t.doc, 'Your bank')) && rowIcon(t.doc, 'Your bank') === '❔', 'a server error reads unknown, never "not connected"');
  ok(/error 500/.test(t.doc.getElementById('sr-mode').textContent), 'the mode line names the error');
  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder({ ok: false, status: 0, data: null }) });
  await settle();
  ok(/no answer from the server/.test(rowText(t.doc, 'Your documents')), 'no answer reads as no answer');

  // escaping
  t = loadTile(TILE, MARK, { me: OWNER_ME, respond: responder(OKS(tenantStatus({
    google: { available: true, connected: true, google_email: '<img src=x onerror=alert(1)>' },
    plaid: { available: true, visible: true, env: '<b>x</b>', items: [{ institution_name: '<i>x</i>', accounts: 1, needs_review: 0 }] } }))) });
  await settle();
  eq(t.doc.getElementById('sr-body').querySelectorAll('img').length, 0, 'an address carrying markup makes no element');

  console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
