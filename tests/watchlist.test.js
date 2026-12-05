'use strict';
/* W2-01 — the Capital Rules Watchlist screen, run (not grepped). Plain node, no dependencies.
   Run:  node tests/watchlist.test.js   (exit code 1 on failure)

     1. The helpers (shared/fl-api-overview.js): escaping, the figure / line / room words for each rule,
        the fix screen for every kind of entry, and that every screen they can open is a real layer.
     2. renderWatchlist on canned GET /api/watchlist answers: RED / YELLOW / UNKNOWN grouped portfolio,
        company, property, deal; UNKNOWN rows say what is missing and link to the fix; an empty list; an
        empty list whose property section could not be read; nothing ever reads as a pass it isn't.
     3. The page in a small DOM with a fake API: signed out asks nothing and shows nothing; a 200 draws the
        groups; a fix button opens its tile; 403 (no companies / no money clearance), unreachable and
        "needs a database update" each say so in plain words and draw no list.
     4. The removed parts stay removed: browser-stored thresholds, the six-gates card, the sample file.
   Made-up data only (the fictitious "Rivergate" set). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event, EventTarget } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
async function settle(n) { for (let i = 0; i < (n || 30); i++) await new Promise((r) => setImmediate(r)); }

const PAGE = 'layers/watchlist/artifact/index.html';
const HELPER = 'shared/fl-api-overview.js';
const O = require(path.join(ROOT, HELPER));
const LAYERS = new Set(JSON.parse(read('config/layers.json')).layers.map((l) => l.id));
function textOf(html) { return createDocument('<div id="x">' + html + '</div>').getElementById('x').textContent.replace(/\s+/g, ' '); }

// ── canned server answers ────────────────────────────────────────────────────────────────
const P1 = '11111111-0000-4000-8000-000000000001', P2 = '11111111-0000-4000-8000-000000000002';
const MIXED = {
  generated_at: '2026-12-04T10:00:00+00:00', week_of: '2026-11-27', scope: { entity_codes: ['RIVERGATE_HOLD'] },
  entries: [
    { kind: 'portfolio_rule', rule: 'liquidity', status: 'UNKNOWN', value: null, threshold: 500000, headroom: null, label: 'Liquidity' },
    { kind: 'property', property_id: P1, address: '12 Rivergate Ct (SAMPLE)', entity_code: 'RIVERGATE_HOLD', rule: 'ltv',
      status: 'RED', value: 0.7, threshold: 0.65, target: 0.5, headroom: -0.05, label: 'Property LTV (original loan / current value)',
      basis: 'original_loan', loan_total: 140000, market_value: 200000, loan_count: 1, original_count: 1, missing: [], reason: null },
    { kind: 'deal', deal_id: 'd1', address: '43 Rivergate Ct (SAMPLE)', entity_code: 'RIVERGATE_HOLD', stage: 'decider', status: 'RED',
      verdict: 'skip', edge_gates: ['price'], label: 'deal underwrite: skip (price)' },
    { kind: 'property', property_id: P2, address: '14 Rivergate Ct (SAMPLE)', entity_code: 'RIVERGATE_HOLD', rule: 'ltv',
      status: 'UNKNOWN', value: null, threshold: 0.65, target: 0.5, headroom: null, label: 'Property LTV (original loan / current value)',
      basis: null, loan_total: null, market_value: 300000, loan_count: 0, original_count: 0, missing: ['no_loan'],
      reason: 'No loan record you can see names this property. If a loan covers it, open the loan and pick this property; if it is owned free and clear, add a loan with a current balance of 0.' },
    { kind: 'entity_rule', entity_code: 'RIVERGATE_HOLD', entity_name: 'Rivergate Holdings', rule: 'ltv', status: 'YELLOW',
      value: 0.56, threshold: 0.65, headroom: 0.09, label: 'LTV' },
  ],
  properties: { available: true, checked: 3, within_rules: 1, listed: 2 },
  counts: { red: 2, yellow: 1, unknown: 2, total: 5 },
};

// ── 1. helpers ───────────────────────────────────────────────────────────────────────────
section('1. helpers');
{
  eq(O.esc(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;', 'esc escapes all five');
  eq(O.figure('ltv', 0.7), '70%', 'ltv as a percent');
  eq(O.figure('ltv', null), '—', 'an unmeasured figure is a dash, never 0');
  eq(O.figure('dscr', 1.1), '1.10×', 'dscr as times');
  eq(O.figure('liquidity', 120000), '$120,000', 'liquidity as money');
  eq(O.figure('per_door', 287.88), '$288 per door a month', 'per door');
  eq(O.lineText('ltv', 0.65), 'ceiling 65%', 'ltv line');
  eq(O.headroomText('ltv', -0.05), '5 points over the ceiling', 'negative ltv headroom = over the ceiling');
  eq(O.headroomText('ltv', 0.09), '9 points under the ceiling', 'positive ltv headroom = under the ceiling');
  eq(O.headroomText('liquidity', -380000), '$380,000 short of the reserve', 'liquidity short');
  eq(O.headroomText('dscr', 0.15), '0.15× above the floor', 'dscr above');
  eq(O.headroomText('per_door', -20), '$20 below the floor', 'per door below');
  eq(O.headroomText('ltv', null), '', 'no headroom on an unmeasured rule');

  eq(O.fixesFor({ kind: 'portfolio_rule', rule: 'ltv', status: 'UNKNOWN' })[0][0], 'portfolio-facts', 'unknown LTV -> Portfolio Facts');
  eq(O.fixesFor({ kind: 'entity_rule', rule: 'per_door', status: 'UNKNOWN' })[0][0], 'portfolio-facts', 'unknown per-door -> Portfolio Facts');
  eq(O.fixesFor({ kind: 'portfolio_rule', rule: 'liquidity', status: 'UNKNOWN' })[0][0], 'accounts-banking', 'unknown liquidity -> Accounts');
  eq(O.fixesFor({ kind: 'portfolio_rule', rule: 'dscr', status: 'UNKNOWN' })[0][0], 'accounts-banking', 'unknown DSCR -> Accounts');
  eq(O.fixesFor({ kind: 'property', status: 'UNKNOWN', missing: ['market_value', 'no_loan'] }).map((f) => f[0]), ['property-file', 'loans-lenders'], 'a property missing both gets both fixes');
  eq(O.fixesFor({ kind: 'property', status: 'UNKNOWN', missing: ['loan_unreadable'] }).map((f) => f[0]), ['loans-lenders'], 'an unreadable loan -> Loans & Lenders');
  eq(O.fixesFor({ kind: 'property', status: 'RED', missing: [] })[0][0], 'property-file', 'a measured property -> its Property File');
  eq(O.fixesFor({ kind: 'deal', status: 'RED' })[0][0], 'deal-screener', 'a deal -> Deal Decider');
  eq(O.fixesFor({ kind: 'entity_rule', rule: 'ltv', status: 'RED' })[0][0], 'capital-rules', 'a measured breach -> Financial Health');

  // every screen the watchlist can open is a real layer
  const kinds = [
    { kind: 'deal' }, { kind: 'property', missing: ['market_value'] }, { kind: 'property', missing: ['no_loan'] },
    { kind: 'property', missing: [] }, { kind: 'entity_rule', rule: 'ltv', status: 'RED' },
  ].concat(['ltv', 'dscr', 'liquidity', 'per_door'].map((r) => ({ kind: 'portfolio_rule', rule: r, status: 'UNKNOWN' })));
  kinds.forEach((e) => O.fixesFor(e).forEach((f) => ok(LAYERS.has(f[0]), 'fix screen "' + f[0] + '" is a layer id')));
  ok(LAYERS.has('capital-rules') && LAYERS.has('watchlist') && LAYERS.has('system'), 'the three overview screens are registered');
}

// ── 2. renderWatchlist ───────────────────────────────────────────────────────────────────
section('2. renderWatchlist');
{
  const out = O.renderWatchlist(MIXED);
  const sum = textOf(out.summary), body = out.body, txt = textOf(body);
  ok(/5 items to watch/.test(sum), 'summary counts the items');
  ok(/2 outside the rules · 1 near the line · 2 can't be measured yet/.test(sum), 'summary splits them in plain words');
  ok(/week ending Nov 27, 2026/.test(sum), 'summary says which week');
  ok(/3 properties checked, 1 within the rules/.test(sum), 'summary says what the property section checked');
  const order = Array.from(body.matchAll(/data-group="([a-z_]+)"/g)).map((m) => m[1]);
  eq(order, ['portfolio_rule', 'entity_rule', 'property', 'deal'], 'groups in order: portfolio, company, property, deal');
  ok(/WHOLE PORTFOLIO/.test(txt) && /BY COMPANY/.test(txt) && /BY PROPERTY/.test(txt) && /DEALS IN PROGRESS/.test(txt), 'group titles');

  // the unknown liquidity row: says what is missing and links to the fix
  const liq = O.entryHtml(MIXED.entries[0]);
  ok(/Can't measure yet/.test(textOf(liq)), 'unknown reads "can\'t measure yet"');
  ok(/No bank account is connected yet\./.test(textOf(liq)), 'unknown liquidity says what is missing');
  ok(/data-open="accounts-banking"/.test(liq), 'unknown liquidity links to Accounts');
  ok(!/b-green|Within the rule/.test(liq), 'an unknown rule never reads as a pass');
  ok(/reserve \$500,000/.test(textOf(liq)) && !/\$0\b/.test(textOf(liq)), 'the line shows as context; no made-up zero');

  // the red property on an original loan amount
  const red = textOf(O.entryHtml(MIXED.entries[1]));
  ok(/Outside the rule/.test(red) && /12 Rivergate Ct \(SAMPLE\) · loan-to-value/.test(red), 'red property title');
  ok(/70% · ceiling 65% · 5 points over the ceiling/.test(red), 'red property figure, line and room');
  ok(/Loans \$140,000 over a current value of \$200,000/.test(red), 'red property loan over value');
  ok(/Measured as original loan \/ current value\./.test(red) && /original amount, which overstates/.test(red), 'original-loan basis said plainly');
  ok(/Measured as loan balance \/ current value\./.test(textOf(O.entryHtml(Object.assign({}, MIXED.entries[1], {
    label: 'Property LTV (loan balance / current value)', basis: 'current_balance', original_count: 0 })))), 'a current-balance measure is named as such');
  ok(/data-open="property-file"/.test(O.entryHtml(MIXED.entries[1])), 'a measured property links to its Property File');

  // the unknown property: the server's reason and the fix
  const unk = O.entryHtml(MIXED.entries[3]);
  ok(/No loan record you can see names this property/.test(textOf(unk)), 'unknown property carries the server reason');
  ok(/data-open="loans-lenders"/.test(unk), 'no loan -> Loans & Lenders');
  ok(!/Loans \$/.test(textOf(unk)), 'no loan total is shown for an unmeasured property');

  // the company row and the deal row
  ok(/Rivergate Holdings · Loan-to-value \(debt\)/.test(txt) && /56% · ceiling 65% · 9 points under the ceiling/.test(txt), 'company row');
  ok(/The deal check says skip: price outside the deal targets\./.test(txt), 'deal row in plain words');
  ok(/data-open="deal-screener"/.test(body), 'deal row links to Deal Decider');

  // escaping: every server value is escaped
  const evil = '<img src=x onerror="alert(1)">\'';
  const ev = O.renderWatchlist({ entries: [
    { kind: 'entity_rule', entity_name: evil, entity_code: 'X', rule: 'ltv', status: 'UNKNOWN', value: null, threshold: 0.65, headroom: null },
    { kind: 'property', address: evil, rule: 'ltv', status: 'UNKNOWN', missing: ['market_value'], reason: evil },
    { kind: 'deal', address: evil, status: 'RED', verdict: 'skip', edge_gates: [evil] },
  ], counts: { unknown: 2, red: 1 }, properties: { available: true, checked: 1, within_rules: 0 } }).body;
  ok(ev.indexOf('<img') < 0 && ev.indexOf('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;') >= 0, 'names, addresses, reasons and gates are escaped');

  // an empty list: nothing to watch — but only when the property section was read
  let e = O.renderWatchlist({ entries: [], counts: { red: 0, yellow: 0, unknown: 0, total: 0 }, properties: { available: true, checked: 2, within_rules: 2, listed: 0 } });
  ok(/Nothing to watch/.test(textOf(e.summary)), 'empty list says nothing to watch');
  ok(/2 properties checked, 2 within the rules/.test(textOf(e.summary)), 'and how many properties were checked');
  ok(/No property is outside the rules or unmeasured/.test(textOf(e.body)), 'the property group says so');
  e = O.renderWatchlist({ entries: [], counts: {}, properties: { available: false, state: 'needs_update' } });
  ok(!/Nothing to watch/.test(textOf(e.summary)) && /Partly checked/.test(textOf(e.summary)), 'property section missing: not "nothing to watch"');
  ok(/database update that has not been applied yet/.test(textOf(e.summary)), 'and says why');
  ok(!/No property is outside the rules/.test(textOf(e.body)) && /database update/.test(textOf(e.body)), 'the property group does not claim properties are fine when they were not checked');
  e = O.renderWatchlist({ entries: [], counts: {}, properties: { available: false, state: 'error' } });
  ok(/could not be read just now/.test(textOf(e.summary)), 'a read failure says so');
  e = O.renderWatchlist({ entries: [], counts: {} });
  ok(/Partly checked/.test(textOf(e.summary)) && /not on this server yet/.test(textOf(e.summary)), 'an older server with no property section is not "nothing to watch"');
  e = O.renderWatchlist({ entries: [], counts: {}, properties: { available: true, checked: 0 } });
  ok(/No properties are on file/.test(textOf(e.summary)), 'no properties on file said plainly');
  ok(!/No property is outside the rules/.test(textOf(e.body)), 'no properties: the group does not say they are within the rules');

  // all unknown: nothing green anywhere
  const allUnk = O.renderWatchlist({ entries: ['ltv', 'dscr', 'liquidity', 'per_door'].map((r) => ({ kind: 'portfolio_rule', rule: r, status: 'UNKNOWN', value: null, headroom: null })),
    counts: { unknown: 4 }, properties: { available: true, checked: 0 } });
  ok(!/b-green|Within the rule|Nothing to watch/.test(allUnk.summary + allUnk.body), 'all-unknown never shows a pass');

  // C-2: an unmeasured property names no basis it was never measured on
  const UNK_PROPS = [
    { kind: 'property', rule: 'ltv', status: 'UNKNOWN', threshold: 0.65, label: 'Property LTV (original loan / current value)', basis: null, missing: ['no_loan'], reason: 'No loan record you can see names this property.' },
    { kind: 'property', rule: 'ltv', status: 'UNKNOWN', threshold: 0.65, label: 'Property LTV (original loan / current value)', basis: null, missing: ['loan_unreadable'], reason: 'A loan amount on this property could not be read.' },
    { kind: 'property', rule: 'ltv', status: 'UNKNOWN', threshold: 0.65, label: 'Property LTV (loan balance / current value)', basis: 'current_balance', loan_total: 50000, market_value: null, missing: ['market_value'], reason: 'No current value is on file for this property.' },
    { kind: 'property', rule: 'ltv', status: 'UNKNOWN', threshold: 0.65, label: 'Property LTV', basis: null, missing: ['no_loan'], reason: 'x' },
  ];
  UNK_PROPS.forEach((p, i) => {
    const t = textOf(O.entryHtml(p));
    ok(!/Measured as/.test(t), 'unmeasured property ' + i + ' never says "Measured as" (' + t + ')');
    ok(/Can't measure yet/.test(t) && t.indexOf(p.reason) >= 0, 'unmeasured property ' + i + ' says it can\'t be measured and why');
  });
  // C-3, board side: no loan-over-value line beside "no value" — a $0 value is never printed as a measure
  const zero = textOf(O.entryHtml({ kind: 'property', rule: 'ltv', status: 'UNKNOWN', threshold: 0.65, label: 'Property LTV', basis: null, loan_total: 140000, market_value: 0,
    missing: ['market_value'], reason: 'The current value on file for this property is $0 or less, so loan-to-value cannot be worked out.' }));
  ok(!/Loans \$140,000 over a current value of \$0/.test(zero) && !/Measured as/.test(zero), 'a property valued at 0 shows no "Loans over a current value of $0" line (' + zero + ')');
  ok(/\$0 or less/.test(zero), 'and carries the server reason for the zero value');

  // C-4: a company or property a hair over the line never reads "0 points over"
  const hair = textOf(O.entryHtml({ kind: 'entity_rule', entity_code: 'RIVERGATE_HOLD', rule: 'ltv', status: 'RED', value: 0.6504, threshold: 0.65, headroom: -0.0004 }));
  ok(/65\.04% · ceiling 65% · 0\.04 points over the ceiling/.test(hair) && !/\b0 points/.test(hair), 'LTV 0.04 points over is said (' + hair + ')');
  const hairP = textOf(O.entryHtml({ kind: 'property', rule: 'ltv', status: 'YELLOW', value: 0.65, threshold: 0.65, headroom: 0, label: 'Property LTV (loan balance / current value)',
    basis: 'current_balance', loan_total: 130000, market_value: 200000, missing: [] }));
  ok(/65% · ceiling 65% · right at the ceiling/.test(hairP), 'a property exactly at the ceiling is "right at the ceiling" (' + hairP + ')');
  const door = textOf(O.entryHtml({ kind: 'entity_rule', entity_code: 'RIVERGATE_HOLD', rule: 'per_door', status: 'RED', value: 299.6, threshold: 300, headroom: -0.4 }));
  ok(/\$299\.60 per door a month · floor \$300\.00 per door a month · \$0\.40 below the floor/.test(door), 'per door 40 cents below is said (' + door + ')');

  // S-1: a member's property figures say they count only the loans she can see
  const memberAnswer = { entries: [], counts: { red: 0, yellow: 0, unknown: 0, total: 0 },
    properties: { available: true, checked: 2, within_rules: 2, listed: 0, covers: 'loans_you_can_see' } };
  const mw = O.renderWatchlist(memberAnswer);
  ok(/2 properties checked, 2 within the rules, counting only the loans you can see\./.test(textOf(mw.summary)), 'the property line says it counts only the loans she can see (' + textOf(mw.summary) + ')');
  ok(/No property is outside the rules or unmeasured on the loans you can see\./.test(textOf(mw.body)), 'the empty property group says "on the loans you can see"');
  ok(!/No property is outside the rules or unmeasured\./.test(textOf(mw.body)), 'and never the unqualified sentence');
  const ownerW = O.renderWatchlist(Object.assign({}, memberAnswer, { properties: Object.assign({}, memberAnswer.properties, { covers: 'all_loans' }) }));
  ok(!/loans you can see/.test(textOf(ownerW.summary + ownerW.body)), 'an owner\'s whole-picture answer carries no such words');
  const memberRow = textOf(O.entryHtml(Object.assign({}, MIXED.entries[1], { covers: 'loans_you_can_see' })));
  ok(/Counts only the loans you can see\./.test(memberRow), 'a member\'s listed property says its figure counts only the loans she can see');
  ok(!/Counts only the loans/.test(textOf(O.entryHtml(MIXED.entries[1]))), 'an owner\'s row does not');

  // C-6: no company in view — not "missing in Portfolio Facts"
  const NONE = { scope: { entity_codes: [] }, week_of: '2026-11-27',
    entries: ['ltv', 'dscr', 'liquidity', 'per_door'].map((r) => ({ kind: 'portfolio_rule', rule: r, status: 'UNKNOWN', value: null, headroom: null })),
    properties: { available: true, checked: 0, within_rules: 0, listed: 0, covers: 'all_loans' }, counts: { unknown: 4, total: 4 } };
  const nw = O.renderWatchlist(NONE, { role: 'owner', is_genesis: false });
  const nwt = textOf(nw.summary + nw.body);
  ok(/No companies in view/.test(nwt) && /No companies are in view for you yet/.test(nwt), 'an owner with no company is told so (' + nwt + ')');
  ok(!/Portfolio Facts|No bank account|WHOLE PORTFOLIO|items to watch/.test(nwt) && !/data-open="portfolio-facts"/.test(nw.body), 'no per-rule "missing" rows or fixes for rules there is nothing to measure for');
  const nm = textOf(O.renderWatchlist(NONE, { role: 'user', is_genesis: false }).summary);
  ok(nm.indexOf("You don't have access to any companies yet.") >= 0 && nm.indexOf('Ask the owner of this account to give you access.') >= 0, 'a member: the frozen wording');
  ok(!/No companies in view/.test(textOf(O.renderWatchlist(MIXED).summary)), 'an answer with companies in view is unchanged');
  ok(!/week ending/.test(nwt), 'no company in view: no week of company figures is claimed');

  // V1-1: no company in view, but a property filed under no company (and a deal) is measured
  const RED_PROP = { kind: 'property', property_id: P1, address: '1 Rivergate Ct (SAMPLE)', entity_code: null, rule: 'ltv',
    status: 'RED', value: 0.8, threshold: 0.65, headroom: -0.15, label: 'Property LTV (loan balance / current value)',
    basis: 'current_balance', loan_total: 160000, market_value: 200000, missing: [] };
  const RED_DEAL = { kind: 'deal', deal_id: 'd9', address: '9 Rivergate Ct (SAMPLE)', entity_code: null, stage: 'decider', status: 'RED', verdict: 'skip', edge_gates: ['price'] };
  const NONE_ROWS = { scope: { entity_codes: [] }, week_of: '2026-11-27',
    entries: [RED_PROP, { kind: 'portfolio_rule', rule: 'ltv', status: 'UNKNOWN', value: null, headroom: null }, RED_DEAL],
    properties: { available: true, checked: 1, within_rules: 0, listed: 1, covers: 'all_loans' }, counts: { red: 2, unknown: 1, total: 3 } };
  const nr = O.renderWatchlist(NONE_ROWS, { role: 'owner', is_genesis: false });
  const nrs = textOf(nr.summary), nrb = textOf(nr.body);
  ok(/2 items to watch/.test(nrs) && /2 outside the rules/.test(nrs), 'the headline counts the property and deal rows drawn (' + nrs + ')');
  ok(!/can't be measured yet/.test(nrs), 'the dropped portfolio row is not counted (' + nrs + ')');
  ok(/b-red/.test(nr.summary), 'the headline is red when a drawn row is outside the rules');
  ok(!/no figures to measure/.test(nrs) && !/No companies in view/.test(nrs), 'a measured row is never under "no figures to measure" (' + nrs + ')');
  ok(/Company and portfolio rules are not measured: no companies are in view for you yet\./.test(nrs), 'the no-company sentence is only about the company and portfolio rules');
  ok(!/week ending/.test(nrs), 'no week of company figures is claimed');
  ok(/1 Rivergate Ct \(SAMPLE\) · loan-to-value/.test(nrb) && /9 Rivergate Ct \(SAMPLE\)/.test(nrb) && !/WHOLE PORTFOLIO/.test(nrb), 'the property and deal rows are drawn, the portfolio row is not');
  const nrm = textOf(O.renderWatchlist(NONE_ROWS, { role: 'user', is_genesis: false }).summary);
  ok(/2 items to watch/.test(nrm) && nrm.indexOf("You don't have access to any companies yet.") >= 0 && nrm.indexOf('Ask the owner of this account to give you access.') >= 0,
    'a member with a drawn row: the headline and the frozen wording (' + nrm + ')');
  // no company, properties checked and all within the rules: not "no figures to measure"
  const NONE_OK = { scope: { entity_codes: [] }, entries: [{ kind: 'portfolio_rule', rule: 'ltv', status: 'UNKNOWN', value: null, headroom: null }],
    properties: { available: true, checked: 2, within_rules: 2, listed: 0, covers: 'all_loans' }, counts: { unknown: 1, total: 1 } };
  const nok = textOf(O.renderWatchlist(NONE_OK, { role: 'owner' }).summary);
  ok(/Nothing to watch/.test(nok) && /Every property checked is within the rules\./.test(nok) && !/no figures to measure/.test(nok), 'checked properties within the rules are said, not "no figures" (' + nok + ')');
  ok(/Company and portfolio rules are not measured/.test(nok) && !/nothing is unmeasured/.test(nok), 'and the company rules are said to be unmeasured');
}

// ── 3. the page in a small DOM ───────────────────────────────────────────────────────────
function bodyOf(rel) {
  const html = read(rel);
  return /<body>([\s\S]*)<\/body>/.exec(html)[1].replace(/<script[\s\S]*?<\/script>/g, '');
}
function inlineScripts(rel) {
  const out = [], re = /<script>([\s\S]*?)<\/script>/g, html = read(rel);
  let m; while ((m = re.exec(html))) out.push(m[1]);
  return out;
}
function makePage(opts) {
  const doc = createDocument(bodyOf(PAGE));
  const target = new EventTarget();
  const calls = [], posted = [];
  const win = {
    document: doc, console, Event, URL, setTimeout, clearTimeout,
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
  win.FLSettings = { mount() {} };
  const ctx = vm.createContext(win);
  vm.runInContext(read(HELPER), ctx, { filename: HELPER });
  inlineScripts(PAGE).forEach((s, i) => vm.runInContext(s, ctx, { filename: PAGE + '#' + i }));
  return { doc, win, calls, posted };
}

async function page() {
  section('3. the page');
  // signed out
  let p = makePage({ signedIn: false, api: () => ({ ok: false, status: 0, data: null }) });
  await settle();
  ok(/Sign in to see the watchlist/.test(p.doc.getElementById('wl-state').textContent), 'signed out says so');
  eq(p.calls.length, 0, 'signed out asks the server nothing');
  eq(p.doc.getElementById('wl-groups').innerHTML, '', 'signed out shows no list');

  // signed in, a mixed answer
  p = makePage({ signedIn: true, api: (m, pth) => (m === 'GET' && pth === '/api/watchlist' ? { ok: true, status: 200, data: MIXED } : { ok: false, status: 404, data: null }) });
  await settle();
  eq(p.calls.map((c) => c.method + ' ' + c.path), ['GET /api/watchlist'], 'one read: GET /api/watchlist');
  const groups = p.doc.getElementById('wl-groups');
  eq(groups.querySelectorAll('.wl-row').length, 5, 'every entry drawn');
  ok(/5 items to watch/.test(p.doc.getElementById('wl-summary').textContent), 'summary drawn');
  eq(p.doc.getElementById('wl-state').style.display, 'none', 'no error state');
  const fix = groups.querySelector('[data-kind="portfolio_rule"] [data-open="accounts-banking"]');
  ok(!!fix, 'the unknown liquidity row has its fix button');
  fix.click();
  eq(p.posted.map((x) => [x.msg.type, x.msg.layer, x.origin]).filter((x) => x[0] === 'tcc:open-layer'),
    [['tcc:open-layer', 'accounts-banking', 'https://board.test']], 'the fix button opens Accounts, posted to the board\'s own origin');

  // a normal answer never asks who is asking
  eq(p.calls.filter((c) => c.path === '/api/me').length, 0, 'companies in view: no /api/me read');
  // C-6: no company in view -> GET /api/me picks the words
  const NONE_ANSWER = { scope: { entity_codes: [] }, entries: [{ kind: 'portfolio_rule', rule: 'ltv', status: 'UNKNOWN', value: null, headroom: null }],
    properties: { available: true, checked: 0 }, counts: { unknown: 1, total: 1 } };
  p = makePage({ signedIn: true, api: (m, pth) => (pth === '/api/watchlist' ? { ok: true, status: 200, data: NONE_ANSWER }
    : pth === '/api/me' ? { ok: true, status: 200, data: { role: 'owner', is_genesis: false, entity_codes: [] } } : { ok: false, status: 404, data: null }) });
  await settle();
  eq(p.calls.map((c) => c.method + ' ' + c.path), ['GET /api/watchlist', 'GET /api/me'], 'no company in view: asks who is asking');
  ok(/No companies are in view for you yet/.test(p.doc.getElementById('wl-summary').textContent), 'an owner with no company is told so on the page');
  eq(p.doc.querySelectorAll('[data-kind="portfolio_rule"]').length, 0, 'no portfolio rows blaming Portfolio Facts');

  // the frozen no-access words
  p = makePage({ signedIn: true, api: () => ({ ok: false, status: 403, data: { detail: 'No entity access granted' } }) });
  await settle();
  const st = p.doc.getElementById('wl-state').textContent;
  ok(st.indexOf("You don't have access to any companies yet.") >= 0 && st.indexOf('Ask the owner of this account to give you access.') >= 0, 'no companies: the frozen wording, both sentences');
  eq(p.doc.getElementById('wl-groups').innerHTML, '', 'refused: no list');

  p = makePage({ signedIn: true, api: () => ({ ok: false, status: 403, data: { detail: "sensitive financials require the 'financials_sensitive' clearance" } }) });
  await settle();
  const st2 = p.doc.getElementById('wl-state').textContent;
  ok(/money figures are not shared with your account/.test(st2), 'no money clearance said plainly');
  ok(!/financials_sensitive/.test(st2), 'no internal capability name reaches the screen');

  p = makePage({ signedIn: true, api: () => ({ ok: false, status: 0, data: null }) });
  await settle();
  ok(/Couldn't reach Foundation Layer/.test(p.doc.getElementById('wl-state').textContent), 'unreachable said plainly');

  p = makePage({ signedIn: true, api: () => ({ ok: false, status: 503, data: { error: 'database_update_needed', detail: 'x' } }) });
  await settle();
  ok(/database update that has not been applied yet/.test(p.doc.getElementById('wl-state').textContent), 'needs a database update said plainly');

  p = makePage({ signedIn: true, api: () => ({ ok: false, status: 500, data: { error: 'internal', request_id: 'req-123' } }) });
  await settle();
  ok(/code 500/.test(p.doc.getElementById('wl-state').textContent) && /req-123/.test(p.doc.getElementById('wl-state').textContent), 'a crash shows its reference');
}

// ── 4. removed parts stay removed ────────────────────────────────────────────────────────
function removed() {
  section('4. removed parts stay removed');
  const html = read(PAGE);
  ['localStorage', 'STUB_PROPERTIES', 'SIX CAPITAL GATES', 'thresholds(', 'tcc_tile_settings::financials', 'Sample property',
    'PREVIEW', 'onclick=', "postMessage({type:'tcc:open-layer', layer:id},'*')", 'fetch('].forEach((s) =>
    ok(html.indexOf(s) < 0, 'the page no longer carries ' + JSON.stringify(s)));
  const api = html.search(/<script src="\.\.\/\.\.\/\.\.\/shared\/fl-api\.js(\?v=[^"]*)?"><\/script>/);
  const helper = html.search(/<script src="\.\.\/\.\.\/\.\.\/shared\/fl-api-overview\.js(\?v=[^"]*)?"><\/script>/);
  ok(api >= 0 && helper > api, 'the page loads shared/fl-api-overview.js after shared/fl-api.js');
  ok(read('sw.js').indexOf("'./shared/fl-api-overview.js'") >= 0, 'the helper is precached');
}

(async () => {
  try {
    await page();
    removed();
  } catch (e) { failed++; console.log('  FAIL: threw ' + (e && e.stack || e)); }
  console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
