#!/usr/bin/env node
/* tests/w5_04_plans_screen.test.js — W5-04: the Plans & Billing screen from the server's answer, and window.flPlan.

   Part A unit-tests shared/fl-api-billing.js (normalize, featureFor, safeTarget, problem, the calls) in a vm.
   Part B runs layers/plans-billing/artifact/index.html's own inline script over tests/mini_dom.js (the helpers of
   tests/w2_30_tile_harness.js), with shared/fl-api-billing.js loaded first and a fake flApi.callX as the API. The
   answers have W5-03b's exact shape: {tenant_id, plan:'foundation', features:[{feature, label, status, seats,
   offered}], checkout_enabled, mode, provisioned, source:'server'} — no price, no who-may-buy field.
   Made-up data only; no network.  Plain node:  node tests/w5_04_plans_screen.test.js   (exit 1 on any failure)

   What it proves:
     A1 normalize reads W5-03b's shape; provisioned:false gives the database-update note; a 404 falls back to the
        entitlements rows; failures give plain words and no features; bad rows are cleaned
     A2 featureFor: registry 'feature' key, then server layer_ids, then LAYER_FEATURE
     A3 safeTarget: exact origin only (lookalikes, http, user@host, javascript:, relative, null refused)
     A4 problem(): 403 / 409 / 422 / 503 / 0 each worded; the calls never throw
     B1 the plan is the server's ('Foundation'), or 'No plan on file yet'; signed out asks nothing
     B2 no price is shown: the registry's price 15 never renders; 'ECH sets the price when you ask'
     B3 add-ons on the account with status words and seats; Text-TARS links to Connections (own origin only)
     B4 off path (FL_BILLING_LIVE unset or not exactly true, checkout_enabled false, feature not offered): no
        Subscribe / Manage button, no checkout or portal call; Request files one POST /api/feedback. Also checkout on
        but the server's layer_billing_enabled off, unreported or unread (catalog): no Subscribe on a layer (C-1)
     B5 on path: one POST /api/billing/checkout {feature:'investor_reporting'}; the page goes only to
        checkout.stripe.com; lookalikes, javascript: and null leave it in place with honest words
     B6 403, 409 (already active / no company), 422, 503, 0 and 502 from checkout are each worded
     B7 Manage billing goes only to billing.stripe.com
     B8 plan read failures (403, 409, 503 database update, 0) are worded
     B9 hostile server strings are escaped
     B10 #return-success / #return=success / #return-cancel / #return-portal are worded (success as a condition,
         never 'Payment received': a link proves nothing, S-1); success re-reads and tells
         the board (tcc:entitlements-changed, targetOrigin === location.origin); an old browser grant still posts
         tcc:purchase */
'use strict';

const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');
const { inlineScript, settle } = require('./w2_30_tile_harness');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const BILLING_SRC = read('shared/fl-api-billing.js');
const PAGE = 'layers/plans-billing/artifact/index.html';
const HTML = read(PAGE);
const ORIGIN = 'https://board.example.test';

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

/* ── Part A: the helper alone ── */
function helper(callX) {
  const win = { URL };
  if (callX) win.flApi = { callX };
  win.window = win;
  const ctx = vm.createContext(Object.assign(win, { console, Promise }));
  vm.runInContext(BILLING_SRC, ctx, { filename: 'fl-api-billing.js' });
  return win.flPlan;
}

function plan(features, extra) {
  return { ok: true, status: 200, data: Object.assign({ tenant_id: '00000000-0000-4000-8000-000000000001',
    plan: 'foundation', features: features, checkout_enabled: false, mode: 'test', provisioned: true, source: 'server' }, extra || {}) };
}
const F = (feature, status, extra) => Object.assign({ feature, label: feature === 'text_tars' ? 'Text-TARS (texting)'
  : feature === 'investor_reporting' ? 'Investor Reporting' : 'Tenant Portal', status, seats: 0, offered: feature !== 'tenant_portal' }, extra || {});
const STD = (irStatus, extra) => plan([F('text_tars', 'inactive'), F('investor_reporting', irStatus || 'inactive'), F('tenant_portal', 'inactive')], extra);

const REGISTRY = { layers: [
  { id: 'financials', title: 'Financials', icon: '$', group: 'money', entitled: true },
  { id: 'rent-roll', title: 'Rent Roll', icon: 'R', group: 'money' },
  { id: 'investor-reporting', title: 'Investor Reporting', icon: 'I', group: 'money', entitled: false, price: 15, tier: 'L2', desc: 'LP statements' },
  { id: 'tenant-portal', title: 'Tenant Portal', icon: 'T', group: 'ops', entitled: false, status_rules: 'soon' },
  { id: 'add-layer', title: 'Add a layer', kind: 'add', group: 'x', entitled: false },
] };

async function partA() {
  section('A1. normalize');
  const P = helper();
  {
    const n = P.normalize(STD('active', { features: [F('text_tars', 'active', { seats: 3 }), F('investor_reporting', 'past_due'), F('tenant_portal', 'inactive')], checkout_enabled: true }), null, REGISTRY);
    eq(n.source, 'server', 'the server shape is read');
    eq(n.plan, 'foundation', 'plan is the server string');
    eq(n.order, ['text_tars', 'investor_reporting', 'tenant_portal'], 'the server order is kept');
    eq(n.features.text_tars.seats, 3, 'seats are read');
    eq(n.features.investor_reporting.status, 'past_due', 'status is read');
    eq(n.features.investor_reporting.offered, true, 'offered is read');
    eq(n.features.tenant_portal.offered, false, 'not offered is read');
    eq(n.checkoutEnabled, true, 'checkout_enabled is read');
    eq(n.portalEnabled, true, 'the portal uses the same switch');
    eq(n.provisioned, true, 'provisioned is read');
    eq(n.note, '', 'no note when provisioned');
    eq(n.layerFeature, { 'investor-reporting': 'investor_reporting', 'tenant-portal': 'tenant_portal' }, 'paid layers map to features');
    ok(!('price_cents' in n.features.text_tars) && !('price' in n.features.text_tars), 'no price is made up');
  }
  {
    const n = P.normalize(STD('active', { provisioned: false }), null, REGISTRY);
    eq(n.source, 'server', 'provisioned:false still reads the rows');
    eq(n.provisioned, false, 'provisioned:false is kept');
    ok(/database update/.test(n.note), 'provisioned:false gives the database-update note: ' + n.note);
    eq(n.features.investor_reporting.status, 'active', 'the rows read through the owner are kept');
  }
  {
    const ents = { ok: true, status: 200, data: [{ feature: 'investor_reporting', status: 'active', seats: 0, manage_allowed: false }, { feature: 'text_tars', status: 'canceled', seats: 2 }] };
    const n = P.normalize({ ok: false, status: 404, data: { detail: 'Not Found' } }, ents, REGISTRY);
    eq(n.source, 'entitlements', '404 falls back to the entitlements rows');
    eq(n.plan, null, 'no plan name from the entitlements list');
    eq(n.features.investor_reporting.status, 'active', 'the row status is read');
    eq(n.features.investor_reporting.offered, false, 'the entitlements list never says what is for sale');
    eq(n.checkoutEnabled, false, 'checkout stays off on the fallback');
    const n2 = P.normalize({ ok: false, status: 404, data: null }, { ok: false, status: 0, data: null }, REGISTRY);
    eq(n2.source, 'none', '404 and no entitlements answer: nothing');
    ok(/reach the server/.test(n2.problem), 'and it says the server was not reached');
  }
  {
    const cases = [
      [{ ok: false, status: 0, data: null }, /Could not reach the server/],
      [{ ok: false, status: 403, data: { detail: 'this account has no access' } }, /no access/],
      [{ ok: false, status: 409, data: { detail: 'this account has no company yet' } }, /no company yet/],
      [{ ok: false, status: 503, data: { detail: 'This part needs a database update that has not been applied yet.' } }, /database update/],
      [{ ok: false, status: 503, data: { detail: 'billing is not configured' } }, /not turned on yet/],
      [{ ok: false, status: 500, data: null }, /Could not read your plan/],
      [{ ok: true, status: 200, data: [] }, /shape/],
      [null, /Could not reach the server/],
    ];
    for (const [ans, re] of cases) {
      const n = P.normalize(ans, null, REGISTRY);
      eq(n.source, 'none', JSON.stringify(ans && ans.status) + ': source none');
      eq(Object.keys(n.features).length, 0, JSON.stringify(ans && ans.status) + ': no features');
      ok(re.test(n.problem), JSON.stringify(ans && ans.status) + ': worded: ' + n.problem);
    }
    const db = P.normalize({ ok: false, status: 503, data: { detail: 'This part needs a database update that has not been applied yet.' } }, null, REGISTRY);
    ok(/database update/.test(db.note) && db.provisioned === false, '503 database update: note and provisioned:false');
  }
  {
    const n = P.normalize(plan([{ feature: '<img>', status: 'active' }, { feature: 'investor_reporting', status: 'weird', seats: -4 },
      { feature: 'investor_reporting', status: 'active' }, null, { feature: 7 }]), null, REGISTRY);
    eq(n.order, ['investor_reporting'], 'a bad feature name is dropped, a duplicate keeps the first');
    eq(n.features.investor_reporting.status, 'inactive', 'an unknown status reads as inactive');
    eq(n.features.investor_reporting.seats, 0, 'negative seats read as 0');
    const n2 = P.normalize(plan([F('investor_reporting', 'active')], { plan: null }), null, REGISTRY);
    eq(n2.plan, null, 'plan:null stays null');
  }

  section('A2. featureFor');
  {
    const n = P.normalize(plan([F('investor_reporting', 'active', { layer_ids: ['lp-desk'] })]), null, REGISTRY);
    eq(P.featureFor({ id: 'x', entitled: false, feature: 'tenant_portal' }, n), 'tenant_portal', 'the registry feature key wins');
    eq(P.featureFor({ id: 'lp-desk', entitled: false }, n), 'investor_reporting', 'server layer_ids are honoured');
    eq(P.featureFor({ id: 'investor-reporting', entitled: false }, n), 'investor_reporting', 'LAYER_FEATURE fallback');
    eq(P.featureFor({ id: 'made-up', entitled: false }, n), null, 'an unknown layer has no feature');
    eq(P.featureFor({ id: 'constructor', entitled: false }, n), null, 'an inherited name is not a feature');
    eq(P.isActive({ id: 'investor-reporting', entitled: false }, n), true, 'isActive: active');
    eq(P.isActive({ id: 'investor-reporting', entitled: false }, P.normalize(STD('past_due'), null, REGISTRY)), false, 'isActive: past_due is not');
  }

  section('A3. safeTarget');
  {
    const C = 'https://checkout.stripe.com', B = 'https://billing.stripe.com';
    eq(P.safeTarget('https://checkout.stripe.com/c/pay/cs_test_1', C), 'https://checkout.stripe.com/c/pay/cs_test_1', 'the exact origin passes');
    eq(P.safeTarget('https://billing.stripe.com/p/session/test_1', B), 'https://billing.stripe.com/p/session/test_1', 'the portal origin passes');
    for (const bad of ['https://checkout.stripe.com.evil.test/pay', 'https://evil.test/checkout.stripe.com', 'http://checkout.stripe.com/pay',
      ['https://user', 'checkout.stripe.com/x'].join('@'), ['https://a:b', 'checkout.stripe.com/x'].join('@'), 'javascript:alert(1)', '/relative', '', null, undefined, 42, {}]) {
      eq(P.safeTarget(bad, C), null, JSON.stringify(bad) + ' is refused');
    }
    eq(P.safeTarget('https://checkout.stripe.com/x', B), null, 'a checkout link is not a portal link');
  }

  section('A4. problem words and calls');
  {
    const w = (st, detail, kind) => P.problem({ ok: false, status: st, data: detail ? { detail } : null }, kind);
    ok(/^Ask your account owner to add this layer\./.test(w(403, 'only a Tenant-Owner can start a subscription', 'checkout')), '403 checkout: ask your account owner');
    ok(/only they can manage billing/.test(w(403, '', 'portal')), '403 portal: owner only');
    ok(/already active/.test(w(409, 'already active on this account', 'checkout')), '409 already active');
    ok(/no company yet/.test(w(409, 'this account has no company yet', 'checkout')), '409 no company');
    ok(/Nothing has been bought/.test(w(409, 'no billing account yet: nothing has been bought on this account', 'portal')), '409 portal nothing bought');
    ok(/not offered right now/.test(w(422, 'Tenant Portal is switched off (ruling R-3)', 'checkout')), '422 not offered (no internal jargon)');
    ok(!/R-3/.test(w(422, 'Tenant Portal is switched off (ruling R-3)', 'checkout')), '422 does not repeat the ruling number');
    eq(w(503, 'billing is not configured: checkout is not turned on yet', 'checkout'), 'Paying online is not turned on yet. Nothing was charged.', '503 checkout: not turned on, nothing charged');
    ok(/Could not reach the server\. Nothing was charged\./.test(w(0, '', 'checkout')), '0 checkout');
    ok(/Stripe could not open/.test(w(502, '', 'checkout')), '502 checkout');
    // RB-03: GET /api/billing/plan answers a platform-support (genesis) sign-in 422 'tenant_id is required for a
    // support read'; that is not "the server could not read that request"
    eq(w(422, 'tenant_id is required for a support read', 'read'), 'Platform support sign-ins have no plan of their own; open an account to see its plan.', '422 support read: plain words for a platform sign-in');
    eq(P.normalize({ ok: false, status: 422, data: { detail: 'tenant_id is required for a support read' } }, null, REGISTRY).problem,
      'Platform support sign-ins have no plan of their own; open an account to see its plan.', 'and normalize carries them');
    eq(w(422, '', 'read'), 'The server could not read that request.', '422 read with any other detail keeps the generic words');
    ok(/not offered right now/.test(w(422, 'tenant_id is required for a support read', 'checkout')), 'checkout 422 is unchanged');

    const calls = [];
    const P2 = helper((m, p, b) => { calls.push([m, p, b]); return Promise.resolve({ ok: true, status: 200, data: { items: [], checkout_enabled: true, layer_checkout_enabled: true } }); });
    await P2.read(); await P2.entitlements(); await P2.checkout('investor_reporting'); await P2.portal();
    const lc = await P2.layerCheckout();
    eq(calls.map((c) => c[0] + ' ' + c[1]), ['GET /api/billing/plan', 'GET /api/entitlements', 'POST /api/billing/checkout', 'POST /api/billing/portal', 'GET /api/billing/catalog'], 'the five calls');
    eq(calls[2][2], { feature: 'investor_reporting' }, 'checkout sends {feature}');
    eq(lc.data, { layer_checkout_enabled: true }, 'layerCheckout reads the catalog\'s layer_checkout_enabled');
    for (const ans of [{ ok: true, status: 200, data: { layer_checkout_enabled: false } }, { ok: true, status: 200, data: { layer_checkout_enabled: 'true' } },
      { ok: true, status: 200, data: {} }, { ok: true, status: 200, data: null }, { ok: false, status: 404, data: null }, { ok: false, status: 0, data: null }]) {
      eq((await helper(() => Promise.resolve(ans)).layerCheckout()).data.layer_checkout_enabled, false, JSON.stringify(ans) + ': the layer switch reads off');
    }
    ok(P2.needsLayerSwitch('investor_reporting') && P2.needsLayerSwitch('tenant_portal') && !P2.needsLayerSwitch('text_tars'), 'every add-on but Text-TARS needs the layer switch');
    eq(P2.normalize(STD('inactive', { checkout_enabled: true }), null, REGISTRY).layerCheckoutEnabled, false, 'normalize starts the layer switch off');
    const r = await P2.checkout('<bad>');
    eq(r.status, 0, 'a bad feature name is not sent');
    eq(calls.length, 5, 'and nothing was asked');
    const none = helper();
    eq(await none.read(), { ok: false, status: 0, data: null }, 'no flApi: status 0, no throw');
    const throws = helper(() => { throw new Error('boom'); });
    eq((await throws.read()).status, 0, 'a throwing callX: status 0');
    const rejects = helper(() => Promise.reject(new Error('boom')));
    eq((await rejects.portal()).status, 0, 'a rejecting callX: status 0');
    const junk = helper(() => Promise.resolve('junk'));
    eq((await junk.read()).status, 0, 'a junk answer: status 0');
  }
}

/* ── Part B: the screen ── */
function bodyMarkup(html) { const b = html.indexOf('<body>'), s = html.indexOf('<script', b); return html.slice(b + 6, s); }

class FakeStorage {
  constructor(init) { this.m = new Map(Object.entries(init || {})); this.writes = []; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.writes.push(k); this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(k); }
}

async function screen(opts) {
  opts = opts || {};
  const doc = createDocument(bodyMarkup(HTML));
  const calls = [], posts = [], submits = [];
  const top = { location: { href: ORIGIN + '/' } };
  const win = {
    document: doc, console, Promise, URL, Object, Array, String, Number, Date, JSON, Math, RegExp, Error,
    localStorage: new FakeStorage(opts.storage),
    location: { origin: ORIGIN, hash: opts.hash || '', href: ORIGIN + '/layers/plans-billing/artifact/index.html' + (opts.hash || '') },
    parent: { postMessage(msg, origin) { posts.push({ msg, origin }); } },
    top: top,
    fetch: async (url) => {
      if (url !== '../../../config/layers.json') throw new Error('unexpected fetch ' + url);
      return { json: async () => JSON.parse(JSON.stringify(opts.registry || REGISTRY)) };
    },
    flApi: {
      authed: () => opts.signedIn !== false, authExpired: () => false,
      callX: (m, p, b) => {
        calls.push({ m, p, b });
        const r = opts.respond ? opts.respond(m, p, b) : null;
        return Promise.resolve(r || { ok: false, status: 0, data: null });
      },
    },
    flFeedback: { submit: async (r) => { submits.push(r); return { id: 'fb-1' }; } },
  };
  if ('live' in opts) win.FL_BILLING_LIVE = opts.live;
  win.window = win; win.self = win;
  const ctx = vm.createContext(win);
  vm.runInContext(BILLING_SRC, ctx, { filename: 'fl-api-billing.js' });
  vm.runInContext(inlineScript(HTML, 'OLD_GRANT_KEY'), ctx, { filename: PAGE });
  await settle(20);
  const $ = (id) => doc.getElementById(id);
  const txt = (id) => ($(id) ? $(id).textContent.replace(/\s+/g, ' ').trim() : '');
  return { doc, win, calls, posts, submits, top, $, txt,
    body: () => doc.body.textContent.replace(/\s+/g, ' '),
    html: () => doc.body.innerHTML,
    q: (sel) => doc.querySelector(sel),
    qa: (sel) => doc.querySelectorAll(sel),
    paths: () => calls.map((c) => c.m + ' ' + c.p) };
}
async function press(s, el) { const r = el.onclick(); await r; await settle(20); return r; }
// GET /api/billing/catalog answers layer billing ON unless a case gives its own answer (the off cases of B4 do).
const LAYER_ON = { ok: true, status: 200, data: { items: [], checkout_enabled: true, layer_checkout_enabled: true, mode: 'test', source: 'server' } };
const responder = (planAns, more) => (m, p, b) => {
  if (p === '/api/billing/plan') return typeof planAns === 'function' ? planAns() : planAns;
  if (more && more[m + ' ' + p]) { const v = more[m + ' ' + p]; return typeof v === 'function' ? v(b) : v; }
  if (m + ' ' + p === 'GET /api/billing/catalog') return LAYER_ON;
  return { ok: false, status: 404, data: null };
};
const LIVE_PLAN = (irStatus) => STD(irStatus || 'inactive', { checkout_enabled: true });

async function partB() {
  section('B1. the plan is the server\'s');
  {
    const s = await screen({ respond: responder(STD('inactive')) });
    eq(s.txt('plan-name'), 'Foundation', 'the plan name comes from the server');
    eq(s.paths().filter((p) => p === 'GET /api/billing/plan').length, 1, 'the plan is read once');
    const n = await screen({ respond: responder(STD('inactive', { plan: null })) });
    eq(n.txt('plan-name'), 'No plan on file yet', 'plan:null -> "No plan on file yet"');
    ok(!/Foundation/.test(n.txt('plan-name')), 'never the hard-coded Foundation');
    const out = await screen({ signedIn: false, respond: responder(STD('active')) });
    eq(out.calls.length, 0, 'signed out: nothing is asked');
    ok(/Sign in to see your plan/.test(out.txt('plan-name')), 'signed out: asks to sign in');
    ok(/Sign in to see your add-ons/.test(out.txt('addons')), 'signed out: add-ons ask to sign in too');
    const fb = await screen({ respond: responder({ ok: false, status: 404, data: null }, { 'GET /api/entitlements': { ok: true, status: 200, data: [{ feature: 'investor_reporting', status: 'active', seats: 0 }] } }) });
    eq(fb.txt('plan-name'), 'No plan on file yet', '404 fallback: no plan name');
    ok(/Investor Reporting/.test(fb.txt('owned')), '404 fallback: the active add-on is on');
    ok(fb.paths().indexOf('GET /api/entitlements') >= 0, '404 fallback reads GET /api/entitlements');
    const db = await screen({ respond: responder(STD('active', { provisioned: false })) });
    ok(/database update/.test(db.txt('plan-note')), 'provisioned:false: the database-update note shows');
  }

  section('B2. no price is invented');
  {
    const s = await screen({ respond: responder(STD('inactive')) });
    ok(!/\$\s?\d/.test(s.body()), 'no dollar figure anywhere');
    ok(!/\b15\b/.test(s.txt('market')), 'the registry price 15 is not rendered');
    ok(/ECH sets the price when you ask/.test(s.txt('market')), 'the market row says ECH sets the price');
  }

  section('B3. add-ons on the account');
  {
    const s = await screen({ respond: responder(plan([F('text_tars', 'active', { seats: 2 }), F('investor_reporting', 'past_due'), F('tenant_portal', 'inactive')])) });
    const a = s.txt('addons');
    ok(/Text-TARS \(texting\)/.test(a) && /2 seats/.test(a), 'Text-TARS with its seats: ' + a);
    ok(/payment past due/.test(a), 'past_due is worded');
    ok(/not offered right now/.test(a), 'a feature not offered says so');
    ok(!/Investor Reporting/.test(s.txt('owned')), 'past_due is not on');
    ok(/Your add-on: payment past due/.test(s.txt('market')), 'the market row names the past-due state');
    const link = s.q('[data-open="connections"]');
    ok(!!link && /Set up in Connections/.test(link.textContent), 'Text-TARS links to Connections');
    await press(s, link);
    eq(s.posts.map((p) => [p.msg.type, p.msg.layer, p.origin]), [['tcc:open-layer', 'connections', ORIGIN]], 'it asks the board (own origin) to open Connections');
    const on = await screen({ respond: responder(STD('active')) });
    ok(/Investor Reporting/.test(on.txt('owned')), 'active: listed under your layers');
    ok(!/Investor Reporting/.test(on.txt('market')), 'active: not in the market');
    eq(on.txt('o-count'), '3', 'layers on counts the active add-on');
  }

  section('B4. off path: no Subscribe, no Manage, no checkout call');
  {
    const offs = [
      { tag: 'FL_BILLING_LIVE unset', opts: { respond: responder(LIVE_PLAN('active')) } },
      { tag: 'FL_BILLING_LIVE "true"', opts: { live: 'true', respond: responder(LIVE_PLAN('active')) } },
      { tag: 'FL_BILLING_LIVE 1', opts: { live: 1, respond: responder(LIVE_PLAN('active')) } },
      { tag: 'checkout_enabled false', opts: { live: true, respond: responder(STD('inactive')) } },
      { tag: 'not offered', opts: { live: true, respond: responder(plan([F('investor_reporting', 'inactive', { offered: false })], { checkout_enabled: true })) } },
      { tag: 'entitlements fallback', opts: { live: true, respond: responder({ ok: false, status: 404, data: null }, { 'GET /api/entitlements': { ok: true, status: 200, data: [] } }) } },
    ];
    for (const o of offs) {
      const s = await screen(o.opts);
      eq(s.qa('[data-buy]').length, 0, o.tag + ': no Subscribe button');
      ok(!s.$('manage-btn'), o.tag + ': no Manage billing button');
      ok(/nothing to bill here/.test(s.txt('invoices')), o.tag + ': invoices say nothing is billed');
      // RB-06: payment is on in the 'not offered' case (checkout_enabled, FL_BILLING_LIVE): the invoice line must not
      // contradict the banner; everywhere else payment is off and the line says so
      if (o.tag === 'not offered') {
        ok(/Online payment is on/.test(s.txt('pay-banner')), o.tag + ': the banner says payment is on');
        ok(!/not turned on/.test(s.txt('invoices')) && /Nothing has been bought on this account/.test(s.txt('invoices')),
          o.tag + ': so the invoices line says nothing was bought, not that payment is off: ' + s.txt('invoices'));
      } else ok(/Online payment is not turned on/.test(s.txt('invoices')), o.tag + ': invoices say payment is off');
      if (o.tag !== 'not offered') ok(/not turned on yet/.test(s.txt('pay-banner')), o.tag + ': the banner says online payment is off');
      if (o.tag !== 'not offered') eq(s.txt('o-pay'), 'Not on yet', o.tag + ': online payment is not on');
      const req = s.q('[data-req="investor-reporting"]');
      if (req) { await press(s, req); eq(s.submits.length, 1, o.tag + ': Request files one feedback'); }
      ok(!s.paths().some((p) => /checkout|portal/.test(p)), o.tag + ': no checkout or portal call');
      if (o.tag !== 'not offered' && o.tag !== 'entitlements fallback') ok(!s.paths().some((p) => /catalog/.test(p)), o.tag + ': the layer switch is not even read');
    }
    // C-1: checkout is on (Text-TARS can be sold) but the server's layer_billing_enabled is off, or cannot be read
    const layerOffs = [
      { tag: 'layer billing off', cat: { ok: true, status: 200, data: { items: [], checkout_enabled: true, layer_checkout_enabled: false } } },
      { tag: 'layer switch not reported', cat: { ok: true, status: 200, data: { items: [], checkout_enabled: true } } },
      { tag: 'catalog 404', cat: { ok: false, status: 404, data: null } },
      { tag: 'catalog unreachable', cat: { ok: false, status: 0, data: null } },
    ];
    for (const o of layerOffs) {
      const s = await screen({ live: true, respond: responder(LIVE_PLAN(), { 'GET /api/billing/catalog': o.cat }) });
      ok(s.paths().indexOf('GET /api/billing/catalog') >= 0, o.tag + ': the layer switch was asked for');
      eq(s.qa('[data-buy]').length, 0, o.tag + ': no Subscribe on Investor Reporting');
      ok(!!s.q('[data-req="investor-reporting"]'), o.tag + ': Request stays');
      ok(!/Online payment is on:/.test(s.txt('pay-banner')), o.tag + ': the banner does not claim layers can be paid online');
      ok(/Text-TARS only/.test(s.txt('pay-banner')) && /not turned on yet/.test(s.txt('pay-banner')), o.tag + ': the banner says layers are not on yet: ' + s.txt('pay-banner'));
      eq(s.txt('o-pay'), 'Text-TARS only', o.tag + ': online payment reads Text-TARS only');
      ok(!s.paths().some((p) => /checkout|portal/.test(p)), o.tag + ': no checkout or portal call');
    }
    const s = await screen({ respond: responder(STD('inactive')) });
    await press(s, s.q('[data-req="investor-reporting"]'));
    eq(s.submits.length, 1, 'Request files exactly one request');
    eq(s.submits[0].severity + '/' + s.submits[0].context, 'idea/add-layer', 'as an idea in add-layer');
    ok(/Nothing was charged/.test(s.txt('buynote')), 'and says nothing was charged');
    eq(s.win.localStorage.writes, [], 'nothing written to the browser');
  }

  section('B5. on path: one checkout, Stripe Checkout only');
  {
    const good = { ok: true, status: 200, data: { checkout_url: 'https://checkout.stripe.com/c/pay/cs_test_1', customer_id: 'cus_test' } };
    const s = await screen({ live: true, respond: responder(LIVE_PLAN(), { 'POST /api/billing/checkout': good }) });
    const buy = s.q('[data-buy]');
    ok(!!buy, 'Subscribe is shown when every switch is on');
    eq(buy && buy.getAttribute('data-buy'), 'investor_reporting', 'for the offered feature');
    eq(s.qa('[data-buy]').length, 1, 'only the offered, not active, feature in the market (Tenant Portal is not offered)');
    ok(!!s.q('[data-req="investor-reporting"]'), 'Request stays beside it');
    await press(s, buy);
    const co = s.calls.filter((c) => c.p === '/api/billing/checkout');
    eq(co.length, 1, 'exactly one checkout call');
    eq(co[0] && co[0].b, { feature: 'investor_reporting' }, 'with {feature}');
    eq(s.top.location.href, 'https://checkout.stripe.com/c/pay/cs_test_1', 'the top window goes to Stripe Checkout');
    eq(s.txt('o-pay'), 'On', 'online payment reads On');
    ok(/Online payment is on/.test(s.txt('pay-banner')), 'the banner says online payment is on');
    for (const bad of [{ checkout_url: 'https://checkout.stripe.com.evil.test/pay' }, { checkout_url: 'javascript:alert(1)' },
      { checkout_url: 'https://billing.stripe.com/x' }, { checkout_url: null }, {}, null]) {
      const t = await screen({ live: true, respond: responder(LIVE_PLAN(), { 'POST /api/billing/checkout': { ok: true, status: 200, data: bad } }) });
      await press(t, t.q('[data-buy]'));
      eq(t.top.location.href, ORIGIN + '/', JSON.stringify(bad) + ': the page stays');
      eq(t.txt('buynote'), 'Paying online is not turned on yet. Nothing was charged.', JSON.stringify(bad) + ': honest words');
    }
    // the switch turned off after the page was drawn: the press asks nothing
    const late = await screen({ live: true, respond: responder(LIVE_PLAN(), { 'POST /api/billing/checkout': good }) });
    late.win.FL_BILLING_LIVE = false;
    await press(late, late.q('[data-buy]'));
    eq(late.calls.filter((c) => c.p === '/api/billing/checkout').length, 0, 'switch off at press time: no checkout call');
    ok(/not turned on yet/.test(late.txt('buynote')), 'and says so');
  }

  section('B6. checkout refusals are worded');
  {
    const cases = [
      [{ ok: false, status: 403, data: { detail: 'only a Tenant-Owner can start a subscription' } }, /^Ask your account owner to add this layer\./],
      [{ ok: false, status: 409, data: { detail: 'already active on this account' } }, /already active/],
      [{ ok: false, status: 409, data: { detail: 'this account has no company yet' } }, /no company yet/],
      [{ ok: false, status: 422, data: { detail: 'Tenant Portal is switched off (ruling R-3)' } }, /not offered right now/],
      [{ ok: false, status: 503, data: { detail: 'billing is not configured: checkout is not turned on yet' } }, /^Paying online is not turned on yet\. Nothing was charged\.$/],
      [{ ok: false, status: 0, data: null }, /Could not reach the server/],
      [{ ok: false, status: 502, data: { detail: 'Stripe could not start the checkout' } }, /Stripe could not open/],
    ];
    for (const [ans, re] of cases) {
      let planReads = 0;
      const s = await screen({ live: true, respond: responder(() => { planReads++; return LIVE_PLAN(); }, { 'POST /api/billing/checkout': ans }) });
      await press(s, s.q('[data-buy]'));
      ok(re.test(s.txt('buynote')), ans.status + ': ' + s.txt('buynote'));
      eq(s.top.location.href, ORIGIN + '/', ans.status + ': the page stays');
      if (ans.status === 409) {
        eq(planReads, 2, '409: the plan is read again');
        eq(s.posts.filter((p) => p.msg.type === 'tcc:entitlements-changed').map((p) => p.origin), [ORIGIN], '409: the board is told, own origin only');
      }
    }
  }

  section('B7. Manage billing: billing.stripe.com only');
  {
    const portal = { ok: true, status: 200, data: { portal_url: 'https://billing.stripe.com/p/session/test_1' } };
    const s = await screen({ live: true, respond: responder(LIVE_PLAN('active'), { 'POST /api/billing/portal': portal }) });
    const m = s.$('manage-btn');
    ok(!!m, 'Manage billing shows when every switch is on and an add-on was bought');
    await press(s, m);
    eq(s.calls.filter((c) => c.p === '/api/billing/portal').length, 1, 'one portal call');
    eq(s.top.location.href, 'https://billing.stripe.com/p/session/test_1', 'the page goes to the billing page');
    const none = await screen({ live: true, respond: responder(LIVE_PLAN('inactive')) });
    ok(!none.$('manage-btn'), 'nothing bought: no Manage billing button');
    for (const bad of ['https://checkout.stripe.com/x', 'https://billing.stripe.com.evil.test/x', 'javascript:alert(1)']) {
      const t = await screen({ live: true, respond: responder(LIVE_PLAN('active'), { 'POST /api/billing/portal': { ok: true, status: 200, data: { portal_url: bad } } }) });
      await press(t, t.$('manage-btn'));
      eq(t.top.location.href, ORIGIN + '/', bad + ': the page stays');
    }
    const r403 = await screen({ live: true, respond: responder(LIVE_PLAN('active'), { 'POST /api/billing/portal': { ok: false, status: 403, data: { detail: 'only the account owner can manage billing' } } }) });
    await press(r403, r403.$('manage-btn'));
    ok(/only they can manage billing/.test(r403.txt('buynote')), 'portal 403 is worded');
    const r409 = await screen({ live: true, respond: responder(LIVE_PLAN('active'), { 'POST /api/billing/portal': { ok: false, status: 409, data: { detail: 'no billing account yet: nothing has been bought on this account' } } }) });
    await press(r409, r409.$('manage-btn'));
    ok(/Nothing has been bought/.test(r409.txt('buynote')), 'portal 409 is worded');
  }

  section('B8. plan read failures are worded');
  {
    const cases = [
      [{ ok: false, status: 403, data: { detail: 'this account has no access' } }, /no access/],
      [{ ok: false, status: 409, data: { detail: 'this account has no company yet' } }, /no company yet/],
      [{ ok: false, status: 503, data: { detail: 'This part needs a database update that has not been applied yet.' } }, /database update/],
      [{ ok: false, status: 503, data: null }, /not turned on yet/],
      [{ ok: false, status: 0, data: null }, /Could not reach the server/],
    ];
    for (const [ans, re] of cases) {
      const s = await screen({ respond: responder(ans) });
      eq(s.txt('plan-name'), 'No plan on file yet', ans.status + ': no plan on file');
      ok(re.test(s.txt('plan-note')), ans.status + ' note: ' + s.txt('plan-note'));
      ok(re.test(s.txt('addons')), ans.status + ' add-ons: ' + s.txt('addons'));
      ok(!/Investor Reporting/.test(s.txt('owned')), ans.status + ': the paid layer is not shown as on');
    }
  }

  section('B9. hostile strings are escaped');
  {
    const evil = '<img src=x onerror=alert(1)> "q" & \'s\'';
    const s = await screen({ respond: responder(plan([F('text_tars', 'active', { label: evil }), F('investor_reporting', 'inactive', { label: evil })], { plan: '<b>x</b>' })),
      registry: { layers: REGISTRY.layers.concat([{ id: 'x"><img src=y>', title: evil, icon: evil, group: 'g', entitled: false, desc: evil }]) } });
    eq(s.qa('img').length, 0, 'no markup injected (no element was made from server or registry text)');
    eq(s.qa('#plan-name b').length, 0, 'the plan name made no element either');
    ok(s.txt('addons').indexOf(evil) >= 0, 'the label is shown as text');
    ok(s.txt('plan-name').indexOf('<b>x</b>') >= 0, 'the plan name is shown as text');
    const reqs = s.qa('[data-req]');
    ok(Array.from(reqs).some((b) => b.getAttribute('data-req') === 'x"><img src=y>'), 'a hostile id survives as an attribute value');
  }

  section('B10. back from Stripe');
  {
    let reads = 0;
    const s = await screen({ hash: '#return-success', respond: responder(() => { reads++; return STD('active'); }) });
    eq(s.txt('return-note'), 'Back from checkout. If the payment went through, the add-on turns on within a minute.', '#return-success is worded as a condition');
    eq(reads, 1, 'the plan is read');
    eq(s.posts.map((p) => [p.msg.type, p.origin]), [['tcc:entitlements-changed', ORIGIN]], 'the board is told once, own origin only');
    const s2 = await screen({ hash: '#return=success', respond: responder(STD('active')) });
    eq(s2.txt('return-note'), 'Back from checkout. If the payment went through, the add-on turns on within a minute.', '#return=success is accepted too');
    // S-1: a bare ?billing=success link (no checkout ran) meets an all-inactive plan: no payment is claimed
    const forged = await screen({ hash: '#return-success', respond: responder(STD('inactive')) });
    ok(!/Payment received/i.test(forged.txt('return-note')) && !/paid/i.test(forged.txt('return-note')), 'success with nothing active claims no payment: ' + forged.txt('return-note'));
    ok(/If the payment went through/.test(forged.txt('return-note')), 'it says so as a condition');
    ok(!/Investor Reporting/.test(forged.txt('owned')), 'and the paid layer stays off');
    ok(!/Payment received/.test(HTML), 'the page never says Payment received');
    const c = await screen({ hash: '#return-cancel', respond: responder(STD('inactive')) });
    eq(c.txt('return-note'), 'Checkout canceled. Nothing was charged.', '#return-cancel is worded');
    eq(c.posts.length, 0, 'cancel: nothing changed, nothing posted');
    const p = await screen({ hash: '#return-portal', respond: responder(STD('active')) });
    ok(/Back from the billing page/.test(p.txt('return-note')), '#return-portal is worded');
    const x = await screen({ hash: '#return-<img>', respond: responder(STD('active')) });
    eq(x.txt('return-note'), '', 'an unknown return says nothing');
    const old = await screen({ storage: { tcc_entitlements: '{"investor-reporting":true}' }, respond: responder(STD('inactive')) });
    eq(old.win.localStorage.getItem('tcc_entitlements'), null, 'an old browser grant is removed');
    eq(old.posts.map((p) => [p.msg.type, p.origin]), [['tcc:purchase', ORIGIN]], 'and the board is told (tcc:purchase, own origin)');
    ok(!/Investor Reporting/.test(old.txt('owned')), 'the old grant turns nothing on');
  }

  section('sources');
  {
    const src = read(PAGE);
    const posts = src.match(/postMessage\(/g) || [];
    const same = src.match(/postMessage\([^;]*,\s*window\.location\.origin\s*\)/g) || [];
    eq(same.length, posts.length, 'every postMessage in the page targets window.location.origin');
    ok(!/FL_BILLING_LIVE\s*=[^=]/.test(src + read('shared/fl-api-billing.js')), 'neither file sets FL_BILLING_LIVE');
    ok(!/startsWith\(/.test(read('shared/fl-api-billing.js')), 'origins are compared parsed, never by prefix');
    ok(src.indexOf('../../../shared/fl-api-billing.js') >= 0, 'the page loads the helper');
    ok(src.indexOf('fl-api-billing.js') < src.indexOf('OLD_GRANT_KEY'), 'before the page script runs');
  }
}

(async () => {
  await partA();
  await partB();
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('CRASH: ' + (e && e.stack || e)); process.exit(1); });
