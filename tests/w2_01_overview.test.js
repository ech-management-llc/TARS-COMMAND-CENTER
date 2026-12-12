'use strict';
/* W2-01 — the SYSTEM roll-up and the Financial Health (capital rules) screens, run (not grepped).
   Plain node, no dependencies.   Run:  node tests/w2_01_overview.test.js   (exit code 1 on failure)

     1. systemRows / systemOverall (shared/fl-api-overview.js) on canned GET /api/connections/status answers:
        each row's state and words, each row linking to the tile that owns it, stale bank activity, a dead
        database, a missing database update, a sign-in with no business, the platform account (its keys
        read, never "working" blind).
     2. renderCapitalRules on canned GET /api/dashboard/scoped answers: value, line, room and a "what moves
        this" line per rule; the roll-up word; which lines are in use; nothing reads as a pass it isn't;
        figures next to the line shown finely enough to tell apart; no company in view in its own words.
     3. Both pages in a small DOM with a fake API: signed out asks nothing; a 200 draws; refusals, a missing
        server update and an unreachable server say so; a row's button opens its tile.
   Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event, EventTarget } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
async function settle(n) { for (let i = 0; i < (n || 30); i++) await new Promise((r) => setImmediate(r)); }

const HELPER = 'shared/fl-api-overview.js';
const SYS_PAGE = 'layers/system/artifact/index.html';
const CR_PAGE = 'layers/capital-rules/artifact/index.html';
const O = require(path.join(ROOT, HELPER));
const LAYERS = new Set(JSON.parse(read('config/layers.json')).layers.map((l) => l.id));
function textOf(html) { return createDocument('<div id="x">' + html + '</div>').getElementById('x').textContent.replace(/\s+/g, ' '); }
const NOW = new Date('2026-12-04T12:00:00');

const OWNER_STATUS = {
  tenant_id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  db: { ok: true },
  agent: { checked: false, reachable: null, detail: 'The assistant check is switched off on the server.' },
  google: { available: true, connected: true, google_email: 'office@rivergate.example', scopes: [], connected_at: '2026-11-01T00:00:00Z' },
  text_tars: { available: true, entitled: false, configured: false, inbound_number_masked: null },
  allow_list: { available: true, entitled: false },
  plaid: { available: true, visible: true, env: 'sandbox', needs_review: 1,
    items: [{ id: 'i1', institution_name: 'Rivergate Credit Union', accounts: 3, needs_review: 1, last_synced: '2026-12-03T08:00:00Z' }] },
  documents: { available: true, count: 0 },
  team: { available: true, visible: true, total: 2, active: 2 },
  transactions: { available: true, latest_date: '2026-12-01' },
  mail_sender: { configured: false, sending_on: false },
  switches: { mail_send_enabled: { on: false, declared: true }, l2_enabled: { on: false, declared: true }, calendar_write_enabled: { on: true, declared: true } },
};
function byId(rows) { const m = {}; rows.forEach((r) => { m[r.id] = r; }); return m; }

// ── 1. SYSTEM ────────────────────────────────────────────────────────────────────────────
section('1. SYSTEM rows');
{
  const rows = O.systemRows(OWNER_STATUS, NOW);
  let r = byId(rows);
  eq(rows.map((x) => x.id), ['db', 'agent', 'plaid', 'transactions', 'google', 'text_tars', 'documents', 'team', 'mail', 'switches'], 'every part has a row, in order');
  eq([r.db.state, r.db.note], ['ok', 'Answered just now.'], 'database answered');
  eq([r.agent.state, r.agent.note], ['unknown', 'The check is switched off on the server.'], 'assistant check switched off = can\'t check, never "working"');
  eq(r.plaid.state, 'attention', 'a test-mode bank with an unassigned account needs attention');
  ok(/1 bank connected, last synced Dec 3, 2026\./.test(r.plaid.note) && /1 account still needs a company assigned\./.test(r.plaid.note) && /Test mode/.test(r.plaid.note), 'bank row words (' + r.plaid.note + ')');
  eq([r.transactions.state, r.transactions.note], ['ok', 'The newest transaction is from Dec 1, 2026.'], 'fresh bank activity');
  eq([r.google.state, r.google.note], ['ok', 'Connected as office@rivergate.example.'], 'google connected');
  eq(r.text_tars.state, 'off', 'Text-TARS not on the plan is "not turned on", not a failure');
  eq([r.documents.state, r.documents.note], ['off', 'Nothing uploaded yet.'], 'no documents');
  eq([r.team.state, r.team.note], ['ok', '2 people on the team.'], 'team');
  eq(r.mail.state, 'off', 'mail sender not set up is "not turned on"');
  eq(r.switches.note, '2 of 3 features switched off on the server for now.', 'switches counted');

  // each row links to the tile that owns it
  const owner = {};
  rows.forEach((x) => { owner[x.id] = x.open && x.open[0]; });
  eq(owner, { db: 'system-requirements', agent: 'system-requirements', plaid: 'accounts-banking', transactions: 'financials',
    google: 'connections', text_tars: 'connections', documents: 'document-navigator', team: 'team-access',
    mail: 'system-requirements', switches: 'system-requirements' }, 'each row opens its owning tile');
  rows.forEach((x) => ok(LAYERS.has(x.open[0]), 'row ' + x.id + ' opens a real layer (' + x.open[0] + ')'));

  const all = O.systemOverall(rows);
  eq([all.tone, all.word], ['ry', 'Needs attention'], 'roll-up: the bank needs attention');
  ok(/^Bank links\./.test(all.sub) && /1 part can't be checked from here/.test(all.sub), 'roll-up names what needs attention and what could not be checked (' + all.sub + ')');

  // stale bank activity
  let s = Object.assign({}, OWNER_STATUS, { transactions: { available: true, latest_date: '2026-11-20' },
    plaid: Object.assign({}, OWNER_STATUS.plaid, { env: undefined, needs_review: 0, items: [{ institution_name: 'x', accounts: 1, needs_review: 0 }] }) });
  r = byId(O.systemRows(s, NOW));
  eq(r.transactions.state, 'attention', 'transactions 14 days old need attention');
  ok(/more than a week ago/.test(r.transactions.note), 'stale bank activity said plainly');
  eq(r.plaid.state, 'ok', 'a bank with nothing to assign (no env given) is working');
  // RC-3 / ruling A-3: the server refuses every bank action outside sandbox, so a production env is never "working"
  const refusedRow = byId(O.systemRows(Object.assign({}, s, { plaid: Object.assign({}, s.plaid, { env: 'production' }) }), NOW)).plaid;
  eq(refusedRow.state, 'attention', 'a production Plaid env (refused by the server) needs attention');
  ok(/Live bank links are not turned on/.test(refusedRow.note) && !/Test mode/.test(refusedRow.note), 'and says live links are refused, not test mode (' + refusedRow.note + ')');
  s = Object.assign({}, s, { transactions: { available: true, latest_date: null } });
  eq(byId(O.systemRows(s, NOW)).transactions.note, 'No bank transactions have arrived yet.', 'no transactions yet');
  s = Object.assign({}, s, { plaid: { available: true, visible: true, env: 'production', items: [], needs_review: 0 } });
  eq(byId(O.systemRows(s, NOW)).plaid.state, 'attention', 'no bank connected needs attention (it feeds the money figures)');

  // a dead database wins the roll-up
  s = Object.assign({}, OWNER_STATUS, { db: { ok: false } });
  eq(O.systemOverall(O.systemRows(s, NOW)).word, 'Something is not working', 'a dead database: something is not working');
  // an assistant that was checked and did not answer
  s = Object.assign({}, OWNER_STATUS, { agent: { checked: true, reachable: false } });
  eq(byId(O.systemRows(s, NOW)).agent.state, 'down', 'an unreachable assistant is down');

  // a section that needs a database update
  s = Object.assign({}, OWNER_STATUS, { documents: { available: false, state: 'needs_update', detail: 'x' }, team: { available: false, state: 'error' } });
  r = byId(O.systemRows(s, NOW));
  eq([r.documents.state, r.documents.note], ['unknown', 'This part needs a database update that has not been applied yet.'], 'needs update said plainly');
  eq([r.team.state, r.team.note], ['unknown', 'This part could not be read just now.'], 'a read failure said plainly');

  // a member: bank and team are the owner's
  s = Object.assign({}, OWNER_STATUS, { plaid: { available: true, visible: false }, team: { available: true, visible: false } });
  r = byId(O.systemRows(s, NOW));
  eq([r.plaid.state, r.team.state], ['unknown', 'unknown'], 'a member is told those parts are the owner\'s, not that they failed');

  // a sign-in with no business: tenant sections are null, no switch map
  const nobiz = { tenant_id: null, db: { ok: true }, agent: { checked: false }, google: null, text_tars: null, allow_list: null, plaid: null, documents: null, team: null, transactions: null };
  r = byId(O.systemRows(nobiz, NOW));
  ok(/not linked to a business account/.test(r.plaid.note) && r.plaid.state === 'unknown', 'no business: rows say so');
  ok(!r.mail && !r.switches && !r.host, 'no business: no mail, switch or platform rows');
  const nb = O.systemOverall(O.systemRows(nobiz, NOW));
  ok(nb.word === 'Everything checked is working' && /can't be checked from here/.test(nb.sub), 'no business: only what was checked is called working, the rest is counted');

  // the platform account
  const gen = Object.assign({}, nobiz, { mail_sender: { configured: true, sending_on: false }, switches: {}, host: { plaid_env: 'sandbox' } });
  r = byId(O.systemRows(gen, NOW));
  eq([r.host.state, r.host.open[0]], ['unknown', 'system-requirements'], 'a host block naming no key is "can\'t check", and links to System Requirements');
  eq(r.switches.note, 'Every feature switch is on.', 'an empty switch map');
  eq(r.mail.note, 'Set up, but sending is switched off on the server.', 'mail set up, sending off');

  // C-5: the platform keys row reads the keys, never "working" blind
  const NO_KEYS = { plaid_env: 'sandbox', anthropic_key_set: false, mail_key_set: false, stripe_mode: 'none', stripe_webhook_secret_set: false,
    twilio_platform_set: false, sms_encryption_key_set: false, sms_signing_key_set: false, google_oauth_set: false, signup_code_set: false,
    security_switches: {} };
  const genBare = Object.assign({}, nobiz, { mail_sender: { configured: false, sending_on: false }, switches: {}, host: NO_KEYS });
  const bareRows = O.systemRows(genBare, NOW);
  r = byId(bareRows);
  eq(r.host.state, 'attention', 'every key missing: the platform keys need attention');
  ok(/^Not set on the server: billing key, AI key, email key,/.test(r.host.note) && /sign-up code\./.test(r.host.note) && /Bank links run in test mode\./.test(r.host.note), 'the missing keys are named (' + r.host.note + ')');
  const bare = O.systemOverall(bareRows);
  ok(bare.word !== 'Everything checked is working' && /Platform keys/.test(bare.sub), 'missing keys never roll up to "everything checked is working" (' + bare.word + ': ' + bare.sub + ')');
  const ALL_KEYS = {};
  Object.keys(NO_KEYS).forEach((k) => { ALL_KEYS[k] = NO_KEYS[k] === false ? true : NO_KEYS[k]; });
  Object.assign(ALL_KEYS, { stripe_mode: 'live', plaid_env: undefined });   // RC-3: plaid env checked on its own below
  eq([O.hostRow(ALL_KEYS).state, O.hostRow(ALL_KEYS).note], ['ok', 'Every platform key the server checks is set.'], 'every key set: working');
  const oneOff = Object.assign({}, ALL_KEYS, { signup_code_set: false });
  eq([O.hostRow(oneOff).state, O.hostRow(oneOff).note], ['attention', 'Not set on the server: sign-up code.'], 'one key missing: named');
  // RULINGS A-9 (2026-12-11): a key an older API still reported (github_app_set) is no longer read, so it is never asked for
  const oldApi = Object.assign({}, ALL_KEYS, { github_app_set: false });
  eq([O.hostRow(oldApi).state, O.hostRow(oldApi).note], ['ok', 'Every platform key the server checks is set.'], 'a leftover github_app_set from an older API is ignored');
  ok(!/GitHub/.test(O.hostRow(genBare.host).note), 'GitHub is never named as a missing platform key');
  // RC-3 / ruling A-3: a non-sandbox Plaid env is refused by the server: attention, and said; sandbox stays test mode
  const liveEnv = O.hostRow(Object.assign({}, ALL_KEYS, { plaid_env: 'production' }));
  eq(liveEnv.state, 'attention', 'a production Plaid env (refused by the server) needs attention');
  ok(/^Every platform key the server checks is set\. Bank links are set to a live mode the server refuses/.test(liveEnv.note), 'and says so (' + liveEnv.note + ')');
  const sbx = O.hostRow(Object.assign({}, ALL_KEYS, { plaid_env: 'sandbox' }));
  eq([sbx.state, sbx.note], ['ok', 'Every platform key the server checks is set. Bank links run in test mode.'], 'sandbox Plaid: keys ok, test mode said');
  const oddBilling = Object.assign({}, ALL_KEYS, { stripe_mode: 'unknown' });
  eq(O.hostRow(oddBilling).state, 'attention', 'a billing key of an unknown kind needs attention');
  ok(/not a kind the server recognises/.test(O.hostRow(oddBilling).note), 'and says so');
  ok(/Billing runs in test mode\./.test(O.hostRow(Object.assign({}, ALL_KEYS, { stripe_mode: 'test' })).note), 'test billing is said');
  eq(O.hostRow({}).state, 'unknown', 'an empty host block: can\'t check');
  const hostHtml = O.renderSystem(genBare, NOW).list;
  ok(hostHtml.indexOf('sk_') < 0 && /data-row="host" data-state="attention"/.test(hostHtml), 'the row is drawn as needing attention, with names only');

  // nothing checked at all
  eq(O.systemOverall([{ state: 'unknown', name: 'x' }]).word, "Can't tell yet", 'nothing checked: can\'t tell, never "working"');

  // escaping
  const evil = '<img src=x onerror="alert(1)">';
  const html = O.renderSystem(Object.assign({}, OWNER_STATUS, { google: { available: true, connected: true, google_email: evil } }), NOW).list;
  ok(html.indexOf('<img') < 0 && html.indexOf('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;') >= 0, 'server text is escaped');
}

// ── 2. Financial Health ──────────────────────────────────────────────────────────────────
section('2. Financial Health');
const DASH = {
  week_of: '2026-11-27', generated_at: '2026-12-04T10:00:00+00:00',
  capital_rules: {
    ltv: { value: 0.56, threshold: 0.65, target: 0.5, status: 'YELLOW', headroom: 0.09, label: 'LTV' },
    dscr: { value: null, threshold: 1.25, status: 'UNKNOWN', headroom: null, label: 'DSCR' },
    liquidity: { value: 120000, threshold: 500000, status: 'RED', headroom: -380000, label: 'Liquidity' },
    per_door: { value: 450, threshold: 300, target_low: 400, target_high: 500, status: 'GREEN', headroom: 150, label: 'Per-door cash flow' },
  },
  capital_rule_settings: { source: 'tenant', values: {}, updated_at: '2026-11-30T09:00:00+00:00', detail: null, database_update_needed: false,
    not_yet_used_by: ['lender_packet', 'underwrite'], coverage_note: 'Your own thresholds are used by the dashboard\'s capital rules and the watchlist\'s company rules.' },
  data_freshness: { bank_sync: { last_export: '2026-12-01', status: 'fresh' }, portfolio_facts: { last_export: null, status: 'awaiting_first_input' } },
};
function cardText(html, rule) {
  const doc = createDocument('<div id="x">' + html + '</div>');
  const el = doc.querySelector('[data-rule="' + rule + '"]');
  return el ? el.textContent.replace(/\s+/g, ' ') : '';
}
{
  const out = O.renderCapitalRules(DASH);
  const head = textOf(out.head);
  ok(/Needs action/.test(head) && /1 rule can't be measured yet\./.test(head), 'roll-up: a red rule needs action; the unmeasured one is counted (' + head + ')');
  const ltv = cardText(out.rules, 'ltv');
  ok(/Near the line/.test(ltv) && /NOW56%/.test(ltv) && /THE LINEceiling 65%/.test(ltv) && /ROOM9 points under the ceiling/.test(ltv), 'LTV value, line and room (' + ltv + ')');
  ok(/Target: 50% or lower\./.test(ltv), 'LTV target shown beside the ceiling');
  ok(/What moves this: Goes down as you pay loans down/.test(ltv), 'LTV what-moves-this line');
  const dscr = cardText(out.rules, 'dscr');
  ok(/Can't measure yet/.test(dscr) && /NOW—/.test(dscr) && /THE LINEfloor 1\.25×/.test(dscr) && /ROOM—/.test(dscr), 'unmeasured DSCR: a dash, the line as context, no room (' + dscr + ')');
  ok(/No loan payments have shown up/.test(dscr) && /What moves this:/.test(dscr), 'unmeasured DSCR says what is missing and what moves it');
  const liq = cardText(out.rules, 'liquidity');
  ok(/Outside the rule/.test(liq) && /NOW\$120,000/.test(liq) && /reserve \$500,000/.test(liq) && /\$380,000 short of the reserve/.test(liq), 'liquidity short of the reserve');
  const pd = cardText(out.rules, 'per_door');
  ok(/Within the rule/.test(pd) && /\$450 per door a month/.test(pd) && /\$150 above the floor/.test(pd) && /Target: \$400 to \$500 per door a month\./.test(pd), 'per door within the rule, with its target');
  ['ltv', 'dscr', 'liquidity', 'per_door'].forEach((k) => ok(/What moves this:/.test(cardText(out.rules, k)), k + ' has a what-moves-this line'));
  const opens = Array.from(out.rules.matchAll(/data-open="([a-z-]+)"/g)).map((m) => m[1]);
  eq(opens, ['portfolio-facts', 'accounts-banking', 'accounts-banking', 'portfolio-facts'], 'each rule links to where its input is corrected');
  opens.forEach((id) => ok(LAYERS.has(id), id + ' is a layer'));
  const notes = textOf(out.notes);
  ok(/These lines are your account's own, last changed Nov 30, 2026\./.test(notes), 'the account\'s own lines said (' + notes + ')');
  ok(/Your own thresholds are used by/.test(notes), 'the coverage note is passed on');
  ok(/Bank activity runs to Dec 1, 2026\./.test(notes) && /Nothing is entered in Portfolio Facts yet\./.test(notes), 'freshness in plain words');

  // the standard lines, with the server's own sentence
  const std = O.renderCapitalRules(Object.assign({}, DASH, { capital_rule_settings: { source: 'default', detail: 'This account has not set its own thresholds, so the standard ones are in use.' } }));
  ok(/has not set its own thresholds/.test(textOf(std.notes)), 'standard lines: the server\'s sentence');

  // nothing measured: no pass anywhere
  const none = O.renderCapitalRules({ capital_rules: {} });
  ok(/No figures yet/.test(textOf(none.head)) && /4 rules can't be measured yet/.test(textOf(none.head)), 'nothing measured: no figures yet');
  ok(!/b-green|Within the rule|Healthy/.test(none.head + none.rules), 'nothing measured never reads as healthy');
  const partial = O.renderCapitalRules({ capital_rules: { ltv: { value: 0.3, threshold: 0.65, status: 'GREEN', headroom: 0.35 } } });
  ok(/Healthy where measured\. 3 rules can't be measured yet\./.test(textOf(partial.head)), 'green with unknowns says "where measured"');

  const evil = '<img src=x onerror="alert(1)">';
  const ev = O.renderCapitalRules(Object.assign({}, DASH, { capital_rule_settings: { source: 'default', detail: evil, coverage_note: evil } }));
  ok(ev.notes.indexOf('<img') < 0 && ev.notes.indexOf('&lt;img') >= 0, 'server sentences are escaped');

  // C-4: next to the line the figures are shown finely enough to tell apart
  const near = O.renderCapitalRules({ capital_rules: {
    ltv: { value: 0.6504, threshold: 0.65, status: 'RED', headroom: -0.0004 },
    dscr: { value: 1.254, threshold: 1.25, status: 'GREEN', headroom: 0.004 },
    liquidity: { value: 499999.6, threshold: 500000, status: 'YELLOW', headroom: -0.4 },
    per_door: { value: 299.6, threshold: 300, status: 'RED', headroom: -0.4 } } });
  const nl = cardText(near.rules, 'ltv'), nd = cardText(near.rules, 'dscr'), nq = cardText(near.rules, 'liquidity'), np = cardText(near.rules, 'per_door');
  ok(/NOW65\.04%/.test(nl) && /ceiling 65%/.test(nl) && /ROOM0\.04 points over the ceiling/.test(nl), 'LTV a hair over: 65.04%, 0.04 points over (' + nl + ')');
  ok(/NOW1\.254×/.test(nd) && /0\.004× above the floor/.test(nd), 'DSCR a hair above: three decimals (' + nd + ')');
  ok(/NOW\$499,999\.60/.test(nq) && /reserve \$500,000\.00/.test(nq) && /\$0\.40 short of the reserve/.test(nq), 'liquidity 40 cents short (' + nq + ')');
  ok(/NOW\$299\.60 per door a month/.test(np) && /floor \$300\.00 per door a month/.test(np) && /\$0\.40 below the floor/.test(np), 'per door 40 cents below (' + np + ')');
  [nl, nd, nq, np].forEach((t) => ok(!/ROOM(0 points|\$0 |0\.00×)/.test(t), 'no rule near its line reads a room of zero (' + t + ')'));
  eq(O.headroomText('ltv', 0), 'right at the ceiling', 'a headroom of exactly 0 is "right at" the line');
  eq(O.headroomText('per_door', 0), 'right at the floor', 'per door exactly at its floor');
  eq([O.figure('ltv', 0.56, 0.09), O.figure('per_door', 450, 150), O.headroomText('liquidity', -380000)], ['56%', '$450 per door a month', '$380,000 short of the reserve'], 'away from the line the usual rounding stays');

  // C-6: no company in view is not "missing in Portfolio Facts"
  const EMPTY = { scope: { global: false, entity_codes: [] }, week_of: '2026-11-27', capital_rules: {
    ltv: { status: 'UNKNOWN', value: null, threshold: 0.65, headroom: null }, dscr: { status: 'UNKNOWN', value: null, threshold: 1.25, headroom: null },
    liquidity: { status: 'UNKNOWN', value: null, threshold: 500000, headroom: null }, per_door: { status: 'UNKNOWN', value: null, threshold: 300, headroom: null } },
    data_freshness: { portfolio_facts: { last_export: null } } };
  ok(O.noCompanies(EMPTY) && !O.noCompanies(DASH) && !O.noCompanies({ scope: { entity_codes: [], filtered: true } }), 'no company in view is told apart (a filter that leaves none is not it)');
  const member = O.renderCapitalRules(EMPTY, { role: 'user', is_genesis: false, entity_codes: [] });
  const mt = textOf(member.head + member.rules + member.notes);
  ok(mt.indexOf("You don't have access to any companies yet.") >= 0 && mt.indexOf('Ask the owner of this account to give you access.') >= 0, 'a member with no company: the frozen wording (' + mt + ')');
  ok(!/Portfolio Facts|No figures yet|bank/i.test(mt) && member.rules === '' && member.none === true, 'no per-rule "missing" reasons and no fix buttons');
  const owner = textOf(O.renderCapitalRules(EMPTY, { role: 'owner', is_genesis: false }).head);
  ok(/No companies are in view for you yet/.test(owner) && owner.indexOf("You don't have access") < 0, 'an owner with no company: no ask-the-owner words (' + owner + ')');
  const unread = textOf(O.renderCapitalRules(EMPTY, null).head);
  ok(/No companies are in view for you yet/.test(unread), 'who is asking unknown: words that claim neither');
  ok(/on the platform yet/.test(textOf(O.renderCapitalRules(EMPTY, { role: 'genesis', is_genesis: true }).head)), 'the platform account with no company anywhere');
}

// ── 3. the pages ─────────────────────────────────────────────────────────────────────────
function bodyOf(rel) { return /<body>([\s\S]*)<\/body>/.exec(read(rel))[1].replace(/<script[\s\S]*?<\/script>/g, ''); }
function inlineScripts(rel) {
  const out = [], re = /<script>([\s\S]*?)<\/script>/g, html = read(rel);
  let m; while ((m = re.exec(html))) out.push(m[1]);
  return out;
}
function makePage(rel, opts) {
  const doc = createDocument(bodyOf(rel));
  const target = new EventTarget();
  const calls = [], posted = [];
  const win = {
    document: doc, console, Event, URL, setTimeout, clearTimeout, Date,
    location: { origin: 'https://board.test' },
    addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
  };
  win.window = win; win.self = win;
  win.parent = { postMessage(msg, origin) { posted.push({ msg, origin }); } };
  doc._window = target;
  win.flApi = {
    authed: () => !!opts.signedIn,
    callX(method, p, body) { calls.push({ method, path: p, body }); return Promise.resolve(opts.api(method, p, body)); },
  };
  const ctx = vm.createContext(win);
  vm.runInContext(read(HELPER), ctx, { filename: HELPER });
  inlineScripts(rel).forEach((s, i) => vm.runInContext(s, ctx, { filename: rel + '#' + i }));
  return { doc, win, calls, posted };
}

async function pages() {
  section('3. the pages');
  // SYSTEM
  let p = makePage(SYS_PAGE, { signedIn: false, api: () => ({ ok: false, status: 0, data: null }) });
  await settle();
  ok(/Sign in/.test(p.doc.getElementById('sys-state').textContent) && p.calls.length === 0, 'SYSTEM signed out: says so, asks nothing');
  eq(p.doc.getElementById('sys-rows').innerHTML, '', 'SYSTEM signed out: no rows');

  p = makePage(SYS_PAGE, { signedIn: true, api: (m, pth) => (pth === '/api/connections/status' ? { ok: true, status: 200, data: OWNER_STATUS } : { ok: false, status: 404, data: null }) });
  await settle();
  eq(p.calls.map((c) => c.method + ' ' + c.path), ['GET /api/connections/status'], 'SYSTEM: one read');
  eq(p.doc.querySelectorAll('.sys-row').length, 10, 'SYSTEM: every row drawn');
  ok(/Needs attention/.test(p.doc.getElementById('sys-head').textContent), 'SYSTEM: the roll-up drawn');
  ok(/Checked with the server just now/.test(p.doc.getElementById('sys-state').textContent), 'SYSTEM: checked just now');
  p.doc.querySelector('[data-row="plaid"] [data-open]').click();
  eq(p.posted.filter((x) => x.msg.type === 'tcc:open-layer').map((x) => [x.msg.layer, x.origin]), [['accounts-banking', 'https://board.test']], 'SYSTEM: the bank row opens Accounts');

  p = makePage(SYS_PAGE, { signedIn: true, api: () => ({ ok: false, status: 404, data: { detail: 'Not Found' } }) });
  await settle();
  ok(/server update that has not been made yet/.test(p.doc.getElementById('sys-state').textContent), 'SYSTEM: a server without the route says so');
  eq(p.doc.getElementById('sys-rows').innerHTML, '', 'SYSTEM: no rows made up');
  p = makePage(SYS_PAGE, { signedIn: true, api: () => ({ ok: false, status: 401, data: null }) });
  await settle();
  ok(/sign-in has ended/.test(p.doc.getElementById('sys-state').textContent), 'SYSTEM: an ended sign-in');

  // Financial Health
  p = makePage(CR_PAGE, { signedIn: false, api: () => ({ ok: false, status: 0, data: null }) });
  await settle();
  ok(/Sign in/.test(p.doc.getElementById('cr-state').textContent) && p.calls.length === 0, 'Financial Health signed out: says so, asks nothing');

  p = makePage(CR_PAGE, { signedIn: true, api: (m, pth) => (pth === '/api/dashboard/scoped' ? { ok: true, status: 200, data: DASH } : { ok: false, status: 404, data: null }) });
  await settle();
  eq(p.calls.map((c) => c.method + ' ' + c.path), ['GET /api/dashboard/scoped'], 'Financial Health: one read');
  eq(p.doc.querySelectorAll('.cr-rule').length, 4, 'Financial Health: four rule cards');
  ok(/Needs action/.test(p.doc.getElementById('cr-head').textContent), 'Financial Health: roll-up drawn');
  ok(/week ending Nov 27, 2026/.test(p.doc.getElementById('cr-state').textContent), 'Financial Health: the week said');
  p.doc.querySelector('[data-rule="ltv"] [data-open]').click();
  eq(p.posted.filter((x) => x.msg.type === 'tcc:open-layer').map((x) => x.msg.layer), ['portfolio-facts'], 'Financial Health: LTV opens Portfolio Facts');

  // C-6: no company in view -> GET /api/me decides the words; a normal answer never asks it
  const EMPTY_DASH = { scope: { global: false, entity_codes: [] }, week_of: '2026-11-27', capital_rules: {
    ltv: { status: 'UNKNOWN' }, dscr: { status: 'UNKNOWN' }, liquidity: { status: 'UNKNOWN' }, per_door: { status: 'UNKNOWN' } } };
  p = makePage(CR_PAGE, { signedIn: true, api: (m, pth) => (pth === '/api/dashboard/scoped' ? { ok: true, status: 200, data: EMPTY_DASH }
    : pth === '/api/me' ? { ok: true, status: 200, data: { role: 'user', is_genesis: false, entity_codes: [] } } : { ok: false, status: 404, data: null }) });
  await settle();
  eq(p.calls.map((c) => c.method + ' ' + c.path), ['GET /api/dashboard/scoped', 'GET /api/me'], 'Financial Health, no company in view: asks who is asking');
  const nh = p.doc.getElementById('cr-head').textContent;
  ok(nh.indexOf("You don't have access to any companies yet.") >= 0 && nh.indexOf('Ask the owner of this account to give you access.') >= 0, 'Financial Health: a member with no company gets the frozen wording');
  eq(p.doc.querySelectorAll('.cr-rule').length, 0, 'Financial Health: no per-rule cards blaming Portfolio Facts');
  ok(!/week ending/.test(p.doc.getElementById('cr-state').textContent), 'Financial Health: no week claimed for figures that are not there');
  p = makePage(CR_PAGE, { signedIn: true, api: (m, pth) => (pth === '/api/dashboard/scoped' ? { ok: true, status: 200, data: EMPTY_DASH } : { ok: false, status: 0, data: null }) });
  await settle();
  ok(/No companies are in view for you yet/.test(p.doc.getElementById('cr-head').textContent), 'Financial Health: who is asking unreadable -> words that claim neither');
  p = makePage(CR_PAGE, { signedIn: true, api: (m, pth) => (pth === '/api/dashboard/scoped' ? { ok: true, status: 200, data: Object.assign({ scope: { global: false, entity_codes: ['RIVERGATE_HOLD'] } }, DASH) } : { ok: false, status: 404, data: null }) });
  await settle();
  eq(p.calls.map((c) => c.path), ['/api/dashboard/scoped'], 'Financial Health with companies in view: one read, no /api/me');

  p = makePage(CR_PAGE, { signedIn: true, api: () => ({ ok: false, status: 403, data: { detail: "sensitive financials require the 'financials_sensitive' clearance" } }) });
  await settle();
  const st = p.doc.getElementById('cr-state').textContent;
  ok(/money figures are not shared with your account/.test(st) && !/financials_sensitive/.test(st), 'Financial Health: no clearance said plainly');
  eq(p.doc.getElementById('cr-rules').innerHTML, '', 'Financial Health refused: no cards');

  // the pages load the helper after the shared API helper, and carry no inline handlers
  [SYS_PAGE, CR_PAGE].forEach((rel) => {
    const html = read(rel);
    const api = html.search(/<script src="\.\.\/\.\.\/\.\.\/shared\/fl-api\.js(\?v=[^"]*)?"><\/script>/);
    const helper = html.search(/<script src="\.\.\/\.\.\/\.\.\/shared\/fl-api-overview\.js(\?v=[^"]*)?"><\/script>/);
    ok(api >= 0 && helper > api, rel + ' loads the helper after shared/fl-api.js');
    ok(html.indexOf('onclick=') < 0 && html.indexOf('localStorage') < 0, rel + ' has no inline handlers and no browser-stored figures');
  });
}

(async () => {
  try { await pages(); } catch (e) { failed++; console.log('  FAIL: threw ' + (e && e.stack || e)); }
  console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
