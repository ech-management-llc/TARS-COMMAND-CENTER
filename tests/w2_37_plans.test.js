'use strict';
/* W2-37 — the Business Plan screen writes the plan the Lender Packet reads (shared/fl-api-plans.js).
   Plain node, no dependencies: fl-api.js and fl-api-plans.js run in a vm window over the small test DOM
   (tests/mini_dom.js) holding the screen's own markup, with a fake fetch answering by path. Nothing reaches a
   network. Made-up data only (the fictitious "Rivergate" set).
   Run:  node tests/w2_37_plans.test.js   (exit code 1 on failure)

     1. The model: sections <-> summary / strategy / details.sections; mode; kept details keys; which plan shows.
     2. Words for every failure: 503 (update pending), 404 (not deployed), 403 (the server's sentence), no answer.
     3. The screen: an owner's browser copy becomes the account's first draft; edits PATCH; activation is the
        owner's control; a member sees the active plan read-only and can start a draft; archive; delete with confirm.
     4. Drop an existing plan: upload, then details.source_document_id, then the "Based on" row; remove it.
     5. Honest when the server cannot save: 503 / 404 keep the text on this device and say so; nothing is escaped
        wrongly (every server value reaches the page through the five-character escaper).
     7-15. Review round 1: another person's draft is never opened by itself (C-1, S-4); words typed after a failed
        save survive a reload and reach the account (C-2); other drafts stay reachable (C-3); the newest earlier text
        is carried (C-4); a fork leaves out a file the member cannot open (C-6, S-5); one write at a time (C-7);
        never another company's plan (S-2); a member's notes move only on her press (S-3); typing while loading.
     16-19. Review round 2: no plan switch drops unsaved words (V1-1); an unlocked team draft stays unlocked for its
        pending words (V1-2); a first draft that landed is not offered again (V1-3); an archived plan stops taking words (V1-4).
     20-24. Integration (wave 2a): unsaved words are kept per plan and for a new plan when the person switches, and are
        offered back (V1-1, V2-1); a save the server refuses for good says so and never traps the person (V2-2); the
        kept words reach the page as text; the page loads this file and mounts the screen; more kept-words rules. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const API_SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-api.js'), 'utf8');
const PLANS_SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-api-plans.js'), 'utf8');
const STATE_SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-state.js'), 'utf8');   // the real per-person copies (25)
const SCREEN = fs.readFileSync(path.join(ROOT, 'layers', 'business-plan', 'artifact', 'index.html'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }

const BASE = 'https://api.rivergate.test';
const OWNER = '11111111-1111-1111-1111-111111111111';
const MEMBER = '22222222-2222-2222-2222-222222222222';
const TENANT = '44444444-4444-4444-4444-444444444444';

// the screen's markup without its scripts (the body up to the first <script>)
function screenBody() {
  const body = /<body>([\s\S]*?)<script/.exec(SCREEN)[1];
  return body;
}

// A server that keeps plans the way the API does (enough of it): owner-only activation, one active plan.
function makeServer(opts) {
  opts = opts || {};
  const plans = new Map();
  let n = 0;
  const S = { plans, calls: [], me: opts.me, listStatus: opts.listStatus || 200, activateStatus: opts.activateStatus, patchStatus: null, postStatus: null, patchFail: null, docs: new Map(), uploads: 0, gate: null };
  let clock = 0;
  const nextStamp = () => new Date(Date.UTC(2026, 11, 1) + (++clock) * 60000).toISOString();
  S.add = function (row) { const id = row.id || ('p' + (++n)); const r = Object.assign({ id, tenant_id: TENANT, status: 'draft', details: null, updated_at: nextStamp() }, row, { id }); plans.set(id, r); return r; };
  S.handle = function (method, p, body) {
    S.calls.push({ method, path: p, body });
    if (p === '/api/me') return S.me ? { status: 200, body: S.me } : { status: 404, body: { detail: 'Not Found' } };
    if (p === '/api/documents' && method === 'POST') {
      if (opts.uploadStatus) return { status: opts.uploadStatus, body: { detail: 'nope' } };
      S.uploads++;
      const id = 'd0c00000-0000-0000-0000-00000000000' + S.uploads;
      S.docs.set(id, { id, name: body.get('file').name, kind: body.get('kind') });
      return { status: 201, body: S.docs.get(id) };
    }
    if (p.startsWith('/api/business-plans')) {
      if (S.listStatus !== 200) return { status: S.listStatus, body: { detail: 'x' } };
      const m = /^\/api\/business-plans(?:\/([^/?]+))?(\/source)?(\?.*)?$/.exec(p);
      const id = m[1] ? decodeURIComponent(m[1]) : null;
      const data = body ? JSON.parse(body) : null;
      if (method === 'GET' && !id) return { status: 200, body: JSON.parse(JSON.stringify(Array.from(plans.values()))) };
      if (method === 'GET' && m[2]) {
        const row = plans.get(id); if (!row) return { status: 404, body: { detail: 'business plan not found' } };
        const did = row.details && row.details.source_document_id;
        if (!did) return { status: 200, body: { plan_id: id, source_document_id: null, state: 'none', document: null } };
        const d = S.docs.get(did);
        if (d && d.hidden) return { status: 200, body: { plan_id: id, source_document_id: did, state: 'not_visible', document: null } };
        return { status: 200, body: d ? { plan_id: id, source_document_id: did, state: 'attached', document: { id: did, name: d.name, kind: d.kind, uploaded_at: null } }
          : { plan_id: id, source_document_id: did, state: 'removed', document: null } };
      }
      const isOwner = S.me && S.me.role === 'owner';
      if (method === 'POST') {
        if (S.postStatus) return { status: S.postStatus, body: { detail: 'x' } };
        if (data.status === 'active' && !isOwner) return { status: 403, body: { detail: 'only the account owner can make a plan the active one lenders see' } };
        if (data.details && data.details.source_document_id) {
          const sd = S.docs.get(data.details.source_document_id);
          if (!sd || sd.hidden) return { status: 404, body: { detail: 'the document this plan is based on was not found, or you cannot open it' } };
        }
        return { status: 201, body: JSON.parse(JSON.stringify(S.add(Object.assign({}, data, { id: null, created_by: S.me && S.me.user_id })))) };
      }
      const row = plans.get(id);
      if (!row) return { status: 404, body: { detail: 'business plan not found' } };
      if (method === 'GET') return { status: 200, body: JSON.parse(JSON.stringify(row)) };   // GET /api/business-plans/{id}
      if (method === 'PATCH') {
        if (S.patchStatus) return { status: S.patchStatus, body: { detail: 'x' } };
        const pf = S.patchFail && S.patchFail(data);
        if (pf) return { status: pf, body: { detail: 'x' } };
        if (data.status === 'active' && S.activateStatus) return { status: S.activateStatus, body: { detail: 'only the account <b>owner</b> can do that' } };
        if (data.status === 'active') plans.forEach(r => { if (r.status === 'active' && r.id !== id) r.status = 'archived'; });
        Object.assign(row, data, { updated_at: nextStamp() });
        return { status: 200, body: JSON.parse(JSON.stringify(row)) };
      }
      if (method === 'DELETE') {
        if (S.deleteStatus) return { status: S.deleteStatus, body: { detail: 'x' } };
        plans.delete(id); return { status: 204, body: null };
      }
    }
    return { status: 404, body: { detail: 'Not Found' } };
  };
  return S;
}

function makeScreen(server, opts) {
  opts = opts || {};
  const doc = createDocument(screenBody());
  const store = opts.store || new Map([['fl_auth_token', 'tok-1']]);   // opts.store: one browser across page loads
  const timers = [];
  const local = opts.sharedLocal || new Map();
  Object.entries(opts.local || {}).forEach(([k, v]) => local.set(k, v));
  const listeners = {};
  const stateCalls = [];
  const win = {
    console, URL, Promise, Object, JSON, Date, Array, String,
    setTimeout: (f) => { timers.push(f); return timers.length; },
    clearTimeout: (i) => { timers[i - 1] = null; },
    FL_API_BASE: BASE,
    document: doc,
    localStorage: {
      get length() { return store.size; }, key: i => Array.from(store.keys())[i] || null,
      getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k),
    },
    FormData: function () { const m = new Map(); this.append = (k, v) => m.set(k, v); this.get = k => m.get(k); },
    confirm: () => (opts.confirm === undefined ? true : opts.confirm),
    posted: [],
    fetch: async (url, init) => {
      const u = new URL(url);
      const method = (init && init.method) || 'GET', body = init && init.body;
      const r = server.handle(method, u.pathname + u.search, body);
      const g = server.gate && server.gate(method, u.pathname, body);
      if (g) await g;
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
    },
    addEventListener(t, f) { (listeners[t] = listeners[t] || []).push(f); },
    fire(t) { (listeners[t] || []).forEach(f => f({ type: t })); },
  };
  win.window = win;
  win.parent = { postMessage: (m) => win.posted.push(m) };
  // opts.realState: the real shared/fl-state.js keeps each person's copies under their own name in the
  // window's localStorage (TD-264); otherwise a fake FLState with one shared map
  win.flAuth = opts.realState
    ? { needsRefresh: () => false, token: () => (store.has('fl_auth_token') ? store.get('fl_auth_token') : null),
        email: () => (store.has('fl_auth_email') ? store.get('fl_auth_email') : null) }
    : { needsRefresh: () => false };
  if (opts.realState) win.atob = (b) => Buffer.from(b, 'base64').toString('binary');
  if (!opts.realState) win.FLState = {
    local: k => (local.has(k) ? JSON.parse(JSON.stringify(local.get(k))) : null),
    setLocal: (k, v) => { stateCalls.push(['setLocal', k]); local.set(k, JSON.parse(JSON.stringify(v))); },
    save: (key, k, v) => { stateCalls.push(['save', key]); local.set(k, JSON.parse(JSON.stringify(v))); },
    flush: () => { stateCalls.push(['flush']); },
    load: (key) => {
      stateCalls.push(['load', key]);
      if (opts.tileState === undefined) return Promise.resolve({ value: null, source: 'none' });
      return Promise.resolve({ value: JSON.parse(JSON.stringify(opts.tileState)), source: opts.tileSource || 'server' });
    },
  };
  const ctx = vm.createContext(win);
  vm.runInContext(API_SRC, ctx, { filename: 'fl-api.js' });
  if (opts.realState) vm.runInContext(STATE_SRC, ctx, { filename: 'fl-state.js' });
  if (!opts.noPlansFile) vm.runInContext(PLANS_SRC, ctx, { filename: 'fl-api-plans.js' });
  // opts.pageScript: the page's own inline script does the mounting (as in a browser)
  if (opts.pageScript) vm.runInContext(opts.pageScript, ctx, { filename: 'business-plan/index.html' });
  const ctl = opts.pageScript ? null : win.FLPlanScreen.mount({ now: opts.now });
  async function runTimers() { await settle(); while (timers.some(Boolean)) { const t = timers.splice(0); t.forEach(f => f && f()); await settle(); } }
  return { win, doc, ctl, server, local, store, stateCalls, runTimers, $: id => doc.getElementById(id) };
}
const ownerMe = { user_id: OWNER, role: 'owner', tenant_id: TENANT, is_genesis: false };
const memberMe = { user_id: MEMBER, role: 'user', tenant_id: TENANT, is_genesis: false };
function textOf(el) { return el ? el.textContent : ''; }
function typeInto(scr, sec, value) {
  const ta = scr.doc.querySelector('textarea[data-sec="' + sec + '"]');
  ta.textContent = value;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}
const writes = (srv, method) => srv.calls.filter(c => c.method === method && c.path.startsWith('/api/business-plans'));
// the unsaved words this device keeps per plan and for a new plan
const keptOf = (local) => ((local.get('fl_business_plan_unsaved_v1') || {}).items || []);
const clickIf = (el) => { if (el) el.click(); return !!el; };

async function main() {
  // a model-only window
  const mctx = vm.createContext({ window: {}, console });
  mctx.window = mctx;
  vm.runInContext(PLANS_SRC, mctx);
  const M = mctx.FLPlanModel;

  section('1. the model');
  {
    const st = { mode: 'manual', sections: { exec: 'Ten doors by 2027', market: 'East Rivergate duplexes', team: 'Two principals', risks: '  ' } };
    const body = M.toPayload(st, { title: 'Rivergate 2026', details: { source_document_id: 'd1', sections: { team: 'old' } }, targets: { doors: 10 } });
    eq(body.title, 'Rivergate 2026', 'the plan keeps its title');
    eq(body.summary, 'Ten doors by 2027', 'the executive summary is the plan summary');
    eq(body.strategy, 'East Rivergate duplexes', 'market & strategy is the plan strategy');
    eq(body.details.sections.team, 'Two principals', 'the other sections ride details.sections');
    eq(body.details.sections.risks, null, 'a blank section is null (not written), never spaces');
    eq(body.details.source_document_id, 'd1', 'the "Based on" id is kept on every save');
    eq(body.details.mode, 'manual', 'the mode rides details.mode');
    ok(!('targets' in body), 'targets are never sent from this screen (goals belong to the plan, not the text)');
    eq(M.toPayload({ mode: 'auto', sections: {} }, null).title, 'Business plan', 'a new plan gets a plain default title');
    const back = M.fromPlan({ summary: 'S', strategy: 'T', details: { mode: 'auto', sections: { capital: 'C', exec: 'ignored' } } });
    eq([back.mode, back.sections.exec, back.sections.market, back.sections.capital], ['auto', 'S', 'T', 'C'], 'a plan row reads back into the eight sections');
    eq(M.fromPlan(null), { mode: 'manual', sections: {} }, 'no plan: manual and empty, never sample text');

    const rows = [
      { id: 'a', status: 'draft', created_by: MEMBER, updated_at: '2026-12-03T00:00:00Z' },
      { id: 'b', status: 'archived', created_by: OWNER, updated_at: '2026-12-04T00:00:00Z' },
      { id: 'c', status: 'active', created_by: MEMBER, updated_at: '2026-11-01T00:00:00Z' },
      { id: 'd', status: 'draft', created_by: OWNER, updated_at: '2026-12-02T00:00:00Z' },
    ];
    const own = { mayActivate: true };
    eq(M.pickPlan(rows, OWNER, own).id, 'c', 'the owner: the active plan shows first, even when a draft is newer');
    eq(M.pickPlan(rows.filter(r => r.id !== 'c'), OWNER, own).id, 'd', 'no active plan: my newest draft');
    eq(M.pickPlan(rows.filter(r => r.id !== 'c' && r.id !== 'd'), OWNER, own), null, "C-1: another person's draft is never opened by itself, not even for the owner");
    eq(M.pickPlan(rows, MEMBER, {}).id, 'a', 'C-3: a member opens her own draft before the active plan she can only read');
    eq(M.pickPlan(rows.filter(r => r.id !== 'a'), MEMBER, {}).id, 'c', 'a member with no draft of her own sees the active plan');
    eq(M.pickPlan(rows, OWNER, { mayActivate: true, preferId: 'a' }).id, 'a', "the plan the owner chose last is opened again (a member's draft he picked)");
    eq(M.pickPlan(rows, MEMBER, { preferId: 'zzz' }).id, 'a', 'a remembered plan that is gone is ignored');
    eq(M.pickPlan([rows[1]], OWNER, own), null, 'an archived plan is never picked');
    eq(M.pickPlan([{ id: 'x', tenant_id: 'T-OTHER', status: 'active' }, { id: 'y', tenant_id: TENANT, status: 'draft', created_by: 'u9' }], OWNER, { tenant: TENANT, mayActivate: true }), null,
      "S-2: another company's active plan is never picked (the platform account lists them all)");
    eq(M.choices(rows, MEMBER, {}).map(r => r.id), ['a', 'c'], 'a member can switch between her drafts and the active plan');
    eq(M.choices(rows, OWNER, own).map(r => r.id), ['a', 'd', 'c'], "the owner also sees the team's drafts");

    eq(M.fromStored({ exec: 'legacy flat text', bogus: 1 }, 'auto'), { mode: 'auto', sections: { exec: 'legacy flat text' } }, 'C-4: the legacy flat shape and the legacy mode key read in');
    eq(M.pickEarlier({ value: { sections: { exec: 'laptop' } }, source: 'server' }, { sections: { exec: 'phone' } }).sections.exec, 'laptop',
      "C-4: the account's tile-state row wins over an unstamped device copy");
    eq(M.pickEarlier({ value: { sections: { exec: 'old' }, saved_at: '2026-12-01T00:00:00Z' }, source: 'server' }, { sections: { exec: 'typed offline' }, saved_at: '2026-12-02T00:00:00Z' }).sections.exec,
      'typed offline', 'a device copy written after the row (its save never reached the server) wins');
    eq(M.pickEarlier({ value: null, source: 'none' }, { sections: { exec: 'phone' } }).sections.exec, 'phone', 'no row: the device copy');
    eq(M.pickPlan(null, OWNER), null, 'no list: nothing');
  }

  section('2. words for every failure');
  {
    const p503 = M.saveProblem({ status: 503, data: { detail: 'x' } }, 'save');
    ok(/database update/.test(p503.words) && p503.offline, '503: a database update is pending; the text is kept on this device');
    const p404 = M.saveProblem({ status: 404, data: null }, 'list');
    ok(/isn't available yet/.test(p404.words) && p404.offline, '404 on the list: not deployed yet');
    const p403 = M.saveProblem({ status: 403, data: { detail: 'only the account owner can make a plan the active one lenders see' } }, 'activate');
    eq([p403.words, p403.offline], ['only the account owner can make a plan the active one lenders see', false], "403: the server's own sentence");
    ok(/Sign in/.test(M.saveProblem({ status: 0 }, 'save').words), 'no session: sign in to keep it');
    ok(/went wrong/.test(M.saveProblem({ status: 500 }, 'save').words), 'a 500 is never shown as saved');
    eq(M.basedOnWords({ state: 'attached', document: { name: 'Rivergate plan.pdf' } }), 'Based on: Rivergate plan.pdf', 'the Based on row names the file');
    ok(/can't open/.test(M.basedOnWords({ state: 'not_visible' })), 'a document the viewer cannot open is not named');
    ok(/deleted/.test(M.basedOnWords({ state: 'removed' })), 'a deleted document is said to be deleted');
    eq(M.basedOnWords({ state: 'none' }), '', 'no source: no row');
  }

  section('3a. an owner: the browser copy becomes the first draft on his press; edits save; activation');
  {
    const srv = makeServer({ me: ownerMe });
    const scr = makeScreen(srv, { local: { fl_business_plan_v1: { mode: 'manual', sections: { exec: 'Ten doors by 2027' } } } });
    await scr.ctl.ready; await scr.runTimers();
    eq(writes(srv, 'POST').length, 0, 'S-3: nothing is sent on load');
    ok(!!scr.doc.querySelector('[data-plan-hold="earlier"]'), 'the card offers to save the earlier text');
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'Ten doors by 2027', 'and shows it');
    ok(scr.doc.querySelector('textarea[data-sec="exec"]').hasAttribute('readonly'), 'read-only until he decides');
    scr.doc.querySelector('[data-act="hold-yes"]').click();
    await scr.runTimers();
    const posts = writes(srv, 'POST');
    eq(posts.length, 1, 'one plan created on the press');
    const body = JSON.parse(posts[0].body);
    eq([body.status, body.summary, body.title], ['draft', 'Ten doors by 2027', 'Business plan'], 'it is a draft carrying the earlier text');
    ok(/saved to your account/.test(textOf(scr.$('bp-persist'))), 'the badge claims a save only after the server said so');
    ok(/Draft/.test(textOf(scr.doc.querySelector('[data-plan-line]'))), 'the card says it is a draft');
    ok(!!scr.doc.querySelector('[data-act="activate"]'), 'the owner sees "Make this the plan lenders see"');
    eq(scr.local.get('fl_business_plan_v1').moved_to_plan, true, 'the earlier copy is marked as moved');

    typeInto(scr, 'team', 'Two principals & a PM');
    await scr.runTimers();
    const patches = writes(srv, 'PATCH');
    eq(patches.length, 1, 'an edit sends one PATCH after the pause');
    const pb = JSON.parse(patches[0].body);
    eq([pb.details.sections.team, pb.summary], ['Two principals & a PM', 'Ten doors by 2027'], 'the PATCH carries every section');

    scr.doc.querySelector('[data-act="activate"]').click();
    await scr.runTimers();
    const last = JSON.parse(writes(srv, 'PATCH').slice(-1)[0].body);
    eq(last, { status: 'active' }, 'activation PATCHes the status only');
    ok(/lenders see/.test(textOf(scr.doc.querySelector('[data-plan-line]'))), 'the card now says lenders see this plan');
    ok(!scr.doc.querySelector('[data-act="activate"]'), 'and the activate control is gone');

    scr.$('bp-to-lender').click();
    await scr.runTimers();
    eq(scr.win.posted.slice(-1)[0], { type: 'tcc:open-layer', layer: 'lender-packet' }, 'Open Lender Packet still opens it');

    const srvN = makeServer({ me: ownerMe });   // "Not now" keeps the earlier text where it is
    const later = makeScreen(srvN, { local: { fl_business_plan_v1: { mode: 'manual', sections: { exec: 'Keep me' } } } });
    await later.ctl.ready; await later.runTimers();
    later.doc.querySelector('[data-act="hold-no"]').click();
    await later.runTimers();
    eq(writes(srvN, 'POST').length, 0, '"Not now" sends nothing');
    eq(later.local.get('fl_business_plan_v1').sections.exec, 'Keep me', 'and the earlier text stays in its copy for next time');
    eq(later.doc.querySelector('textarea[data-sec="exec"]').value, '', 'the editor is the account plan (none yet)');
  }

  section('3a-2. the earlier screen text moves into the account once, never again');
  {
    const srv = makeServer({ me: ownerMe });
    const scr = makeScreen(srv, { tileState: { mode: 'manual', sections: { risks: 'Rates rise' } } });
    await scr.ctl.ready; await scr.runTimers();
    scr.doc.querySelector('[data-act="hold-yes"]').click();
    await scr.runTimers();
    const posts = writes(srv, 'POST');
    eq(posts.length, 1, 'an empty browser copy: the tile-state row becomes the first draft');
    eq(JSON.parse(posts[0].body).details.sections.risks, 'Rates rise', 'with its text');
    ok(scr.stateCalls.some(c => c[0] === 'save' && c[1] === 'business_plan'), 'the tile-state row is then marked as moved');
    eq(scr.local.get('fl_business_plan_draft_v1').pending, false, 'and the device copy mirrors the plan');

    const srv2 = makeServer({ me: ownerMe });   // the plan was archived on another device
    const again = makeScreen(srv2, { local: { fl_business_plan_v1: { mode: 'manual', sections: { exec: 'old words' }, moved_to_plan: true },
      fl_business_plan_draft_v1: { plan_id: 'gone', base: 'x', mode: 'manual', sections: { exec: 'old words' }, pending: false } } });
    await again.ctl.ready; await again.runTimers();
    eq(writes(srv2, 'POST').length, 0, 'a device copy that mirrored a plan is never carried into a new draft');
    ok(!again.doc.querySelector('[data-plan-hold]'), 'and nothing is offered');
    eq(again.doc.querySelector('textarea[data-sec="exec"]').value, '', 'and the editor starts empty');

    const srv3 = makeServer({ me: ownerMe });
    const moved = makeScreen(srv3, { tileState: { mode: 'manual', sections: {}, moved_to_plan: true } });
    await moved.ctl.ready; await moved.runTimers();
    eq(writes(srv3, 'POST').length, 0, 'a tile-state row already moved is not moved again');
    ok(!moved.doc.querySelector('[data-plan-hold]'), 'and not offered again');
  }

  section('3b. a member: the active plan is read-only; a draft of her own');
  {
    const srv = makeServer({ me: memberMe });
    srv.add({ status: 'active', summary: 'The plan', created_by: MEMBER, details: { mode: 'manual', sections: { team: 'T' } } });
    const scr = makeScreen(srv);
    await scr.ctl.ready; await scr.runTimers();
    ok(!scr.doc.querySelector('[data-act="activate"]'), 'no activate control for a member');
    ok(!scr.doc.querySelector('[data-act="delete"]') && !scr.doc.querySelector('[data-act="archive"]'), 'no delete or archive of the active plan');
    ok(scr.doc.querySelector('textarea[data-sec="exec"]').hasAttribute('readonly'), 'the sections are read-only');
    ok(!!scr.doc.querySelector('[data-plan-readonly]'), 'and the card says only the owner can change it');
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'The plan', 'the plan text shows');
    scr.doc.querySelector('[data-act="fork"]').click();
    await scr.runTimers();
    const post = JSON.parse(writes(srv, 'POST').slice(-1)[0].body);
    eq([post.status, post.summary, post.details.sections.team], ['draft', 'The plan', 'T'], 'her own draft starts from the active plan');
    ok(!!scr.doc.querySelector('[data-plan-ask]'), 'her draft says to ask the owner to make it the plan lenders see');
    ok(!scr.doc.querySelector('[data-act="activate"]'), 'and offers her no activate control on her own draft');
    ok(!scr.doc.querySelector('textarea[data-sec="exec"]').hasAttribute('readonly'), 'and her draft is editable');
  }

  section('3c. a refused activation shows the server sentence, escaped');
  {
    const srv = makeServer({ me: ownerMe, activateStatus: 403 });
    srv.add({ status: 'draft', summary: 'S', created_by: OWNER });
    const scr = makeScreen(srv);
    await scr.ctl.ready; await scr.runTimers();
    scr.doc.querySelector('[data-act="activate"]').click();
    await scr.runTimers();
    const note = scr.doc.querySelector('[data-plan-note]');
    eq(textOf(note), 'only the account <b>owner</b> can do that', 'the words are the server\'s, shown as text');
    ok(!note.querySelector('b'), 'no markup from the server reaches the page');
    ok(/Draft/.test(textOf(scr.doc.querySelector('[data-plan-line]'))), 'and the plan stays a draft');
  }

  section('3d. archive and delete');
  {
    const srv = makeServer({ me: ownerMe });
    const a = srv.add({ status: 'draft', summary: 'Keep me', created_by: OWNER });
    const scr = makeScreen(srv);
    await scr.ctl.ready; await scr.runTimers();
    scr.doc.querySelector('[data-act="archive"]').click();
    await scr.runTimers();
    eq(srv.plans.get(a.id).status, 'archived', 'archive PATCHes status archived');
    ok(/archived/.test(textOf(scr.doc.querySelector('[data-plan-line]'))), 'the card says it is archived and kept');
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, '', 'the editor is clear for a new draft');

    const srv2 = makeServer({ me: ownerMe });
    const b = srv2.add({ status: 'draft', summary: 'S', created_by: OWNER });
    const no = makeScreen(srv2, { confirm: false });
    await no.ctl.ready; await no.runTimers();
    no.doc.querySelector('[data-act="delete"]').click();
    await no.runTimers();
    eq(writes(srv2, 'DELETE').length, 0, 'delete asks first; "Cancel" sends nothing');
    const yes = makeScreen(srv2, { confirm: true });
    await yes.ctl.ready; await yes.runTimers();
    yes.doc.querySelector('[data-act="delete"]').click();
    await yes.runTimers();
    eq(writes(srv2, 'DELETE').length, 1, '"OK" deletes');
    ok(!srv2.plans.has(b.id), 'the plan is gone');
    ok(/No plan saved/.test(textOf(yes.doc.querySelector('[data-plan-line]'))), 'the card says there is no plan now');
  }

  section('4. drop an existing plan');
  {
    const srv = makeServer({ me: ownerMe });
    const scr = makeScreen(srv);
    await scr.ctl.ready; await scr.runTimers();
    eq(writes(srv, 'POST').length, 0, 'an empty newcomer creates nothing on load');
    const file = { name: '<img src=x onerror=alert(1)>.pdf' };
    const input = scr.doc.querySelector('[data-plan-file]');
    ok(!!input, 'the drop box is there');
    input.files = [file];
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await scr.runTimers();
    eq(srv.uploads, 1, 'the file goes to the document store');
    const up = srv.calls.find(c => c.path === '/api/documents');
    eq(up.body.get('kind'), 'business_plan', 'as a business_plan document');
    eq(writes(srv, 'POST').length, 1, 'a draft is created to hold it');
    const patch = JSON.parse(writes(srv, 'PATCH').slice(-1)[0].body);
    eq(patch.details.source_document_id, 'd0c00000-0000-0000-0000-000000000001', 'its id is stored as details.source_document_id');
    const based = scr.doc.querySelector('[data-plan-based]');
    ok(based && textOf(based).indexOf('Based on: <img src=x onerror=alert(1)>.pdf') === 0, 'the Based on row names the file');
    ok(based && !based.querySelector('img'), 'and the file name is text, never markup');

    typeInto(scr, 'exec', 'Ten doors');
    await scr.runTimers();
    const keep = JSON.parse(writes(srv, 'PATCH').slice(-1)[0].body);
    eq(keep.details.source_document_id, 'd0c00000-0000-0000-0000-000000000001', 'a later edit keeps the source id');

    scr.doc.querySelector('[data-act="unlink"]').click();
    await scr.runTimers();
    const un = JSON.parse(writes(srv, 'PATCH').slice(-1)[0].body);
    eq(un.details.source_document_id, null, 'Remove clears the source id');
    ok(!scr.doc.querySelector('[data-plan-based]'), 'and the Based on row goes away');

    const srv2 = makeServer({ me: ownerMe, uploadStatus: 413 });
    const scr2 = makeScreen(srv2);
    await scr2.ctl.ready; await scr2.runTimers();
    await scr2.ctl.dropFile({ name: 'big.pdf' });
    await scr2.runTimers();
    ok(/too large/.test(textOf(scr2.doc.querySelector('[data-plan-note]'))), 'a refused upload says why');
    eq(writes(srv2, 'POST').length + writes(srv2, 'PATCH').length, 0, 'and the plan is not touched');
  }

  section('5. honest when the server cannot save');
  {
    for (const [status, words] of [[503, /database update/], [404, /isn't available yet/]]) {
      const srv = makeServer({ me: ownerMe, listStatus: status });
      const scr = makeScreen(srv, { local: { fl_business_plan_v1: { mode: 'manual', sections: { exec: 'Mine' } } } });
      await scr.ctl.ready; await scr.runTimers();
      ok(words.test(textOf(scr.doc.querySelector('[data-plan-note]'))), status + ': the card says why in plain words');
      eq(textOf(scr.$('bp-persist')), 'kept on this device', status + ': the badge never claims an account save');
      ok(!scr.doc.querySelector('[data-act]'), status + ': no plan controls are offered');
      eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'Mine', status + ': the text stays');
      typeInto(scr, 'exec', 'Mine, edited');
      await scr.runTimers();
      eq(writes(srv, 'POST').length + writes(srv, 'PATCH').length, 0, status + ': nothing is sent to the plan routes');
      ok(scr.stateCalls.some(c => c[0] === 'save' && c[1] === 'business_plan'), status + ': the edit is kept in the browser copy (tile-state path)');
      eq(scr.local.get('fl_business_plan_v1').sections.exec, 'Mine, edited', status + ': with the new words');
    }

    const srv = makeServer({ me: ownerMe });
    srv.add({ status: 'draft', summary: '</textarea><script>alert(1)</script>', created_by: OWNER, details: { sections: { team: '"quoted" & \'apos\'' } } });
    const scr = makeScreen(srv);
    await scr.ctl.ready; await scr.runTimers();
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, '</textarea><script>alert(1)</script>', 'plan text reaches the page as text');
    ok(!scr.doc.querySelector('#bp-body script'), 'no script element is created from plan text');
    eq(scr.doc.querySelector('textarea[data-sec="team"]').value, '"quoted" & \'apos\'', 'all five characters survive the escaper');
  }

  section("7. C-1 / S-4: a member's draft never replaces the owner's own text");
  {
    const srv = makeServer({ me: ownerMe });
    srv.add({ id: 'jane', status: 'draft', summary: 'Member Jane draft', created_by: MEMBER });
    const scr = makeScreen(srv, { local: { fl_business_plan_v1: { mode: 'manual', sections: { exec: 'OWNER own plan text' } } } });
    await scr.ctl.ready; await scr.runTimers();
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'OWNER own plan text', "the owner's own text is on the screen, not Jane's");
    eq(scr.local.get('fl_business_plan_v1').sections.exec, 'OWNER own plan text', 'his copy is untouched');
    eq(writes(srv, 'PATCH').length, 0, "nothing is written into Jane's draft");
    scr.doc.querySelector('[data-act="hold-yes"]').click();
    await scr.runTimers();
    const post = JSON.parse(writes(srv, 'POST').slice(-1)[0].body);
    eq(post.summary, 'OWNER own plan text', 'his text becomes his own draft');
    eq(srv.plans.get('jane').summary, 'Member Jane draft', "and Jane's draft is unchanged");
    ok(!!scr.doc.querySelector('[data-pick="jane"]'), "Jane's draft is offered on the card for him to open");
    typeInto(scr, 'exec', 'OWNER more');
    await scr.runTimers();
    ok(writes(srv, 'PATCH').length > 0 && writes(srv, 'PATCH').every(c => !/\/jane$/.test(c.path)), "his typing never goes to Jane's draft");

    const srv2 = makeServer({ me: ownerMe });   // no text of his own: Jane's draft is offered, not opened
    srv2.add({ id: 'jane', status: 'draft', summary: 'Member Jane draft', created_by: MEMBER });
    const s2 = makeScreen(srv2);
    await s2.ctl.ready; await s2.runTimers();
    eq(s2.doc.querySelector('textarea[data-sec="exec"]').value, '', "Jane's draft is not opened by itself");
    s2.doc.querySelector('[data-pick="jane"]').click();
    await s2.runTimers();
    eq(s2.doc.querySelector('textarea[data-sec="exec"]').value, 'Member Jane draft', 'he opens it from the card');
    ok(s2.doc.querySelector('textarea[data-sec="exec"]').hasAttribute('readonly'), 'it is read-only until he chooses to edit it');
    ok(!!s2.doc.querySelector('[data-act="unlock"]') && !!s2.doc.querySelector('[data-act="fork"]'), 'with "Edit this draft" and "Start my own draft"');
    s2.doc.querySelector('[data-act="unlock"]').click();
    await s2.runTimers();
    typeInto(s2, 'team', 'Owner note');
    await s2.runTimers();
    eq(JSON.parse(writes(srv2, 'PATCH').slice(-1)[0].body).details.sections.team, 'Owner note', 'after "Edit this draft" his typing saves into it');
  }

  section('8. C-2: words typed after a failed save are kept and reach the account');
  {
    const shared = new Map();
    const srv = makeServer({ me: ownerMe });
    srv.add({ id: 'p1', status: 'draft', summary: 'v1 old', created_by: OWNER });
    const scr = makeScreen(srv, { sharedLocal: shared });
    await scr.ctl.ready; await scr.runTimers();
    srv.patchStatus = 503;
    typeInto(scr, 'exec', 'v2 NEWER words');
    await scr.runTimers();
    ok(/kept on this device/.test(textOf(scr.$('bp-persist'))), 'the badge says it is not in the account yet');
    eq([shared.get('fl_business_plan_draft_v1').pending, shared.get('fl_business_plan_draft_v1').sections.exec], [true, 'v2 NEWER words'], 'the device copy holds the newer words, marked unsaved');
    srv.patchStatus = null;
    const back = makeScreen(srv, { sharedLocal: shared });
    await back.ctl.ready; await back.runTimers();
    eq(back.doc.querySelector('textarea[data-sec="exec"]').value, 'v2 NEWER words', 'on the next visit the newer words are on the screen');
    eq(srv.plans.get('p1').summary, 'v2 NEWER words', 'and saved to the account plan (it had not changed since)');
    eq(shared.get('fl_business_plan_draft_v1').pending, false, 'the device copy is a plain mirror again');

    // the same session: the save is tried again when the connection returns
    const srvB = makeServer({ me: ownerMe });
    srvB.add({ id: 'p1', status: 'draft', summary: 'v1', created_by: OWNER });
    const live = makeScreen(srvB);
    await live.ctl.ready; await live.runTimers();
    srvB.patchStatus = 503;
    typeInto(live, 'exec', 'typed in a tunnel');
    await live.runTimers();
    srvB.patchStatus = null;
    live.win.fire('online');
    await live.runTimers();
    eq(srvB.plans.get('p1').summary, 'typed in a tunnel', 'the "online" event sends what waited');
    ok(/saved to your account/.test(textOf(live.$('bp-persist'))), 'and the badge says saved');

    // the plan changed in the account meanwhile: the person decides
    const sharedC = new Map([['fl_business_plan_draft_v1', { plan_id: 'p1', base: 'an-older-stamp', mode: 'manual', sections: { exec: 'device words' }, pending: true }]]);
    const srvC = makeServer({ me: ownerMe });
    srvC.add({ id: 'p1', status: 'draft', summary: 'laptop words', created_by: OWNER });
    const c = makeScreen(srvC, { sharedLocal: sharedC });
    await c.ctl.ready; await c.runTimers();
    ok(!!c.doc.querySelector('[data-plan-hold="conflict"]'), 'a changed plan: the card asks which words to keep');
    eq(writes(srvC, 'PATCH').length, 0, 'and nothing is overwritten before the answer');
    eq(c.doc.querySelector('textarea[data-sec="exec"]').value, 'device words', "this device's words are shown");
    c.doc.querySelector('[data-act="hold-yes"]').click();
    await c.runTimers();
    eq(srvC.plans.get('p1').summary, 'device words', '"Use this device\'s words" saves them');

    // the plan was deleted elsewhere while typing: the words are kept, then saved as a new draft on the press
    const sharedD = new Map();
    const srvD = makeServer({ me: ownerMe });
    srvD.add({ id: 'p1', status: 'draft', summary: 'S', created_by: OWNER });
    const d = makeScreen(srvD, { sharedLocal: sharedD });
    await d.ctl.ready; await d.runTimers();
    srvD.plans.delete('p1');
    typeInto(d, 'exec', 'words after delete');
    await d.runTimers();
    ok(!!d.doc.querySelector('[data-plan-hold="orphan"]'), 'a 404: the card says the plan is gone and offers a new draft');
    eq(writes(srvD, 'POST').length, 0, 'nothing is created without the press');
    const d2 = makeScreen(srvD, { sharedLocal: sharedD });
    await d2.ctl.ready; await d2.runTimers();
    ok(!!d2.doc.querySelector('[data-plan-hold="orphan"]'), 'a reload still has the words and asks again');
    d2.doc.querySelector('[data-act="hold-yes"]').click();
    await d2.runTimers();
    eq(JSON.parse(writes(srvD, 'POST').slice(-1)[0].body).summary, 'words after delete', 'they become a new draft');
  }

  section('9. C-3: other drafts stay reachable once a plan is active');
  {
    const srv = makeServer({ me: ownerMe });
    srv.add({ id: 'act', status: 'active', summary: 'Active words', created_by: OWNER });
    srv.add({ id: 'mdraft', status: 'draft', summary: 'Member words', created_by: MEMBER });
    const scr = makeScreen(srv);
    await scr.ctl.ready; await scr.runTimers();
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'Active words', 'the owner opens the active plan');
    scr.doc.querySelector('[data-pick="mdraft"]').click();
    await scr.runTimers();
    ok(!!scr.doc.querySelector('[data-act="activate"]'), "the member's draft can be made the plan lenders see");
    scr.doc.querySelector('[data-act="activate"]').click();
    await scr.runTimers();
    eq([srv.plans.get('mdraft').status, srv.plans.get('act').status], ['active', 'archived'], 'activated; the old active plan is archived');

    const shared = new Map();
    const msrv = makeServer({ me: memberMe });
    msrv.add({ id: 'act', status: 'active', summary: 'The plan', created_by: MEMBER });
    const m = makeScreen(msrv, { sharedLocal: shared });
    await m.ctl.ready; await m.runTimers();
    m.doc.querySelector('[data-act="fork"]').click();
    await m.runTimers();
    typeInto(m, 'exec', 'my fork words');
    await m.runTimers();
    const m2 = makeScreen(msrv, { sharedLocal: shared });
    await m2.ctl.ready; await m2.runTimers();
    eq(m2.doc.querySelector('textarea[data-sec="exec"]').value, 'my fork words', 'her fork is what opens after a reload');
    ok(!m2.doc.querySelector('textarea[data-sec="exec"]').hasAttribute('readonly'), 'and it is editable');
    ok(!!m2.doc.querySelector('[data-pick="act"]'), 'the active plan is still on the card to look at');
    eq(writes(msrv, 'POST').length, 1, 'no orphan drafts are made on reload');
  }

  section('10. C-4: the newest earlier text is the one carried over');
  {
    const srv = makeServer({ me: ownerMe });
    const scr = makeScreen(srv, { local: { fl_business_plan_v1: { mode: 'manual', sections: { exec: 'STALE phone text' } } },
      tileState: { mode: 'manual', sections: { exec: 'NEWER laptop text' } } });
    await scr.ctl.ready; await scr.runTimers();
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'NEWER laptop text', "the account's tile-state row wins over an older phone copy");
    scr.doc.querySelector('[data-act="hold-yes"]').click();
    await scr.runTimers();
    eq(JSON.parse(writes(srv, 'POST')[0].body).summary, 'NEWER laptop text', 'and is the one saved');

    const srv2 = makeServer({ me: ownerMe });
    const flat = makeScreen(srv2, { tileState: { exec: 'legacy flat text' } });
    await flat.ctl.ready; await flat.runTimers();
    eq(flat.doc.querySelector('textarea[data-sec="exec"]').value, 'legacy flat text', 'the legacy flat shape is read');
    flat.doc.querySelector('[data-act="hold-yes"]').click();
    await flat.runTimers();
    eq(writes(srv2, 'POST').length ? JSON.parse(writes(srv2, 'POST')[0].body).summary : null, 'legacy flat text', 'and carried over');
  }

  section('11. C-6 / S-5: a fork carries the "Based on" file only when the member can open it');
  {
    const srv = makeServer({ me: memberMe });
    srv.docs.set('d-owner', { id: 'd-owner', name: 'owner.pdf', kind: 'business_plan', hidden: true });
    srv.add({ id: 'act', status: 'active', summary: 'The plan', created_by: MEMBER, details: { source_document_id: 'd-owner' } });
    const scr = makeScreen(srv);
    await scr.ctl.ready; await scr.runTimers();
    ok(/can't open/.test(textOf(scr.doc.querySelector('[data-plan-based]'))), 'she sees a file she cannot open');
    scr.doc.querySelector('[data-act="fork"]').click();
    await scr.runTimers();
    const posts = writes(srv, 'POST');
    ok(posts.length === 1 && !('source_document_id' in JSON.parse(posts[0].body).details), 'the fork leaves the file out');
    eq(srv.plans.size, 2, 'and the draft is created');

    const srv2 = makeServer({ me: memberMe });
    srv2.docs.set('d-mine', { id: 'd-mine', name: 'mine.pdf', kind: 'business_plan' });
    srv2.add({ id: 'act', status: 'active', summary: 'The plan', created_by: MEMBER, details: { source_document_id: 'd-mine' } });
    const s2 = makeScreen(srv2);
    await s2.ctl.ready; await s2.runTimers();
    s2.doc.querySelector('[data-act="fork"]').click();
    await s2.runTimers();
    eq(JSON.parse(writes(srv2, 'POST').slice(-1)[0].body).details.source_document_id, 'd-mine', 'a file she can open is carried');
  }

  section('12. C-7: a section save never undoes a "Based on" change in flight');
  {
    const srv = makeServer({ me: ownerMe });
    srv.add({ id: 'p1', status: 'draft', summary: 'S', created_by: OWNER });
    const scr = makeScreen(srv);
    await scr.ctl.ready; await scr.runTimers();
    let release;
    const held = new Promise(r => { release = r; });
    srv.gate = (method, p, body) => (method === 'PATCH' && typeof body === 'string' && /d0c0/.test(body) && !/"summary"/.test(body) ? held : null);
    const dropping = scr.ctl.dropFile({ name: 'plan.pdf' });
    await settle();
    typeInto(scr, 'exec', 'typed during the drop');
    const pending = scr.runTimers();
    await settle();
    release();
    await dropping; await pending; await scr.runTimers();
    const row = srv.plans.get('p1');
    eq([row.summary, row.details.source_document_id], ['typed during the drop', 'd0c00000-0000-0000-0000-000000000001'], 'the server keeps both the words and the file');

    let releaseU;
    const heldU = new Promise(r => { releaseU = r; });
    srv.gate = (method, p, body) => (method === 'PATCH' && typeof body === 'string' && /"source_document_id":null/.test(body) && !/"summary"/.test(body) ? heldU : null);
    const unlinking = scr.ctl.act('unlink');
    await settle();
    typeInto(scr, 'team', 'typed during remove');
    const pendingU = scr.runTimers();
    await settle();
    releaseU();
    await unlinking; await pendingU; await scr.runTimers();
    eq([srv.plans.get('p1').details.sections.team, srv.plans.get('p1').details.source_document_id], ['typed during remove', null], 'Remove is not undone by a save sent meanwhile');
    srv.gate = null;
  }

  section("13. S-2: the platform account never edits another company's plan");
  {
    const gMe = { user_id: '33333333-3333-3333-3333-333333333333', role: 'genesis', tenant_id: TENANT, is_genesis: true };
    const srv = makeServer({ me: gMe });
    srv.add({ id: 'foreign', tenant_id: 'T-OTHER', status: 'active', summary: 'Other company', created_by: 'x' });
    const scr = makeScreen(srv);
    await scr.ctl.ready; await scr.runTimers();
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, '', "another company's plan is not opened");
    ok(!scr.doc.querySelector('[data-pick="foreign"]'), 'nor offered');
    typeInto(scr, 'exec', 'genesis words');
    await scr.runTimers();
    eq(writes(srv, 'PATCH').filter(c => /foreign/.test(c.path)).length, 0, 'no PATCH reaches it');
    eq(srv.plans.get('foreign').summary, 'Other company', 'and it is unchanged');

    const srv2 = makeServer({ me: Object.assign({}, gMe, { tenant_id: null }) });
    srv2.add({ id: 'foreign', tenant_id: 'T-OTHER', status: 'active', summary: 'Other company', created_by: 'x' });
    const s2 = makeScreen(srv2);
    await s2.ctl.ready; await s2.runTimers();
    ok(/isn't part of one company/.test(textOf(s2.doc.querySelector('[data-plan-note]'))), 'outside a company the card says there is no plan to edit here');
    typeInto(s2, 'exec', 'x');
    await s2.runTimers();
    eq(writes(srv2, 'PATCH').length + writes(srv2, 'POST').length, 0, 'and nothing is written');
  }

  section("14. S-3: a member's notes become a draft only on her press, and she is told the owner can see it");
  {
    const srv = makeServer({ me: memberMe });
    const scr = makeScreen(srv, { tileState: { mode: 'manual', sections: { exec: 'my private notes' } } });
    await scr.ctl.ready; await scr.runTimers();
    eq(writes(srv, 'POST').length, 0, 'no POST on load');
    ok(/account owner/.test(textOf(scr.doc.querySelector('[data-plan-visible]'))), 'the card says the owner can see a saved draft');
    scr.doc.querySelector('[data-act="hold-yes"]').click();
    await scr.runTimers();
    eq(writes(srv, 'POST').length, 1, 'the press saves it');
  }

  section('15. words typed before the account answers are not lost');
  {
    const srv = makeServer({ me: ownerMe });
    const p1 = srv.add({ id: 'p1', status: 'draft', summary: 'v1', created_by: OWNER });
    const shared = new Map([['fl_business_plan_draft_v1', { plan_id: 'p1', base: p1.updated_at, mode: 'manual', sections: { exec: 'v1' }, pending: false }]]);
    let release;
    const held = new Promise(r => { release = r; });
    srv.gate = (method, p) => (method === 'GET' && p === '/api/business-plans' ? held : null);
    const scr = makeScreen(srv, { sharedLocal: shared });
    await settle();
    typeInto(scr, 'exec', 'typed while loading');
    await settle();
    srv.gate = null;
    release();
    await scr.ctl.ready; await scr.runTimers();
    eq(srv.plans.get('p1').summary, 'typed while loading', 'they go to the plan the device copy belongs to');
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'typed while loading', 'and stay on the screen');

    const srv2 = makeServer({ me: ownerMe, listStatus: 503 });
    const off = makeScreen(srv2, { local: { fl_business_plan_v1: { mode: 'manual', sections: { exec: 'Mine' } } } });
    await off.ctl.ready; await off.runTimers();
    typeInto(off, 'exec', 'Mine, typed offline');
    srv2.listStatus = 200;
    off.win.fire('online');
    await off.runTimers();
    ok(!!off.doc.querySelector('[data-plan-hold="earlier"]'), 'when the account comes back the notes are offered');
    eq(off.doc.querySelector('textarea[data-sec="exec"]').value, 'Mine, typed offline', 'with the words typed offline');
    off.doc.querySelector('[data-act="hold-yes"]').click();
    await off.runTimers();
    eq(JSON.parse(writes(srv2, 'POST').slice(-1)[0].body).summary, 'Mine, typed offline', 'and saved as they are');
  }

  section('16. V1-1: switching plans never drops words the account has not taken');
  {
    const shared = new Map();
    const srv = makeServer({ me: ownerMe });
    srv.add({ id: 'd', status: 'draft', summary: 'Draft', created_by: OWNER });
    srv.add({ id: 'a', status: 'active', summary: 'Active', created_by: OWNER });
    const scr = makeScreen(srv, { sharedLocal: shared });
    await scr.ctl.ready; await scr.runTimers();
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'Active', 'the owner opens the active plan');
    srv.patchStatus = 503;
    typeInto(scr, 'exec', 'unsaved active edits');
    await scr.runTimers();
    eq([shared.get('fl_business_plan_draft_v1').plan_id, shared.get('fl_business_plan_draft_v1').pending, shared.get('fl_business_plan_draft_v1').sections.exec],
      ['a', true, 'unsaved active edits'], 'before the pick the device copy holds them, unsaved, for plan a');
    scr.doc.querySelector('[data-pick="d"]').click();
    await scr.runTimers();
    // (changed at integration: the pick used to be refused; now the plan switches and the words are kept for plan a)
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'Draft', 'the pick goes through: the other plan opens');
    const noteV1 = textOf(scr.doc.querySelector('[data-plan-note]'));
    ok(/not saved to your account yet/.test(noteV1) && /kept on this device/.test(noteV1), 'and the card says in plain words that his words are not saved and are kept here');
    eq(keptOf(shared).map(k => [k.plan_id, k.sections.exec]), [['a', 'unsaved active edits']], 'the unsaved copy for plan a holds them');
    ok(!!scr.doc.querySelector('[data-plan-kept] [data-kept]'), 'and the card offers them back');
    eq(srv.plans.get('a').summary, 'Active', 'nothing of them reached the account yet');
    srv.patchStatus = null;
    const back = makeScreen(srv, { sharedLocal: shared });
    await back.ctl.ready; await back.runTimers();
    eq(keptOf(shared).map(k => k.sections.exec), ['unsaved active edits'], 'after a reload the words are still kept');
    ok(!!back.doc.querySelector('[data-plan-kept] [data-kept]'), 'and still offered on the card');
    if (back.doc.querySelector('[data-plan-kept] [data-kept]')) back.doc.querySelector('[data-plan-kept] [data-kept]').click();
    await back.runTimers();
    ok(!!back.doc.querySelector('[data-plan-hold="kept"]'), 'opening them shows plan a and asks what to do with the words');
    eq(back.doc.querySelector('textarea[data-sec="exec"]').value, 'unsaved active edits', 'with the words on the screen');
    eq(writes(srv, 'PATCH').filter(c => /unsaved active edits/.test(c.body)).length, 2, 'nothing more is sent before he answers (only the two refused tries: the save, and the one before the switch)');
    if (back.doc.querySelector('[data-act="hold-yes"]')) back.doc.querySelector('[data-act="hold-yes"]').click();
    await back.runTimers();
    eq(srv.plans.get('a').summary, 'unsaved active edits', '"Put them back in this plan" saves them to plan a');
    eq(keptOf(shared).length, 0, 'and the kept copy is cleared once the account has them');
    ok(!back.doc.querySelector('[data-plan-kept]'), 'nothing is offered any more');

    // the connection is back when he picks: the words are saved first, then the plan switches
    srv.patchStatus = 503;
    typeInto(back, 'exec', 'second try');
    await back.runTimers();
    srv.patchStatus = null;
    back.doc.querySelector('[data-pick="d"]').click();
    await back.runTimers();
    eq([srv.plans.get('a').summary, back.doc.querySelector('textarea[data-sec="exec"]').value], ['second try', 'Draft'], 'saved, then switched');

    // an earlier-notes hold pressed while the open plan's words are still unsaved
    const sharedE = new Map();
    const srvE = makeServer({ me: ownerMe });
    const e1 = srvE.add({ id: 'e1', status: 'draft', summary: 'v1', created_by: OWNER });
    sharedE.set('fl_business_plan_draft_v1', { plan_id: 'e1', base: e1.updated_at, mode: 'manual', sections: { exec: 'pending push words' }, pending: true });
    srvE.patchStatus = 503;
    const e = makeScreen(srvE, { sharedLocal: sharedE, tileState: { mode: 'manual', sections: { exec: 'old notes' } } });
    await e.ctl.ready; await e.runTimers();
    ok(!!e.doc.querySelector('[data-plan-hold="earlier"]'), 'the earlier notes are offered while the push failed');
    e.doc.querySelector('[data-act="hold-yes"]').click();
    await e.runTimers();
    eq(writes(srvE, 'POST').length, 0, 'no new draft replaces the unsaved words');
    eq([sharedE.get('fl_business_plan_draft_v1').plan_id, sharedE.get('fl_business_plan_draft_v1').pending, sharedE.get('fl_business_plan_draft_v1').sections.exec],
      ['e1', true, 'pending push words'], 'the device copy still holds the words for e1');
    srvE.patchStatus = null;
    e.doc.querySelector('[data-act="hold-yes"]').click();
    await e.runTimers();
    eq([srvE.plans.get('e1').summary, JSON.parse(writes(srvE, 'POST').slice(-1)[0].body).summary], ['pending push words', 'old notes'], 'once connected: e1 gets its words, then the notes become a draft');
  }

  section("17. V1-2: words typed in a team member's unlocked draft come back editable and reach it");
  {
    const srv = makeServer({ me: ownerMe });
    const jane = srv.add({ id: 'jane', status: 'draft', summary: 'Jane words', created_by: MEMBER });
    const shared = new Map([['fl_business_plan_draft_v1', { plan_id: 'jane', base: jane.updated_at, mode: 'manual', sections: { exec: 'OWNER edits' }, pending: true }]]);
    const scr = makeScreen(srv, { sharedLocal: shared });
    await scr.ctl.ready; await scr.runTimers();
    eq(srv.plans.get('jane').summary, 'OWNER edits', 'the words go to the draft he had unlocked');
    ok(!scr.doc.querySelector('textarea[data-sec="exec"]').hasAttribute('readonly'), 'and it is still open for editing');
    ok(textOf(scr.$('bp-persist')) !== 'view only', 'the badge does not say view only');

    const srvC = makeServer({ me: ownerMe });
    srvC.add({ id: 'jane', status: 'draft', summary: 'Jane newer words', created_by: MEMBER });
    const sharedC = new Map([['fl_business_plan_draft_v1', { plan_id: 'jane', base: 'an-older-stamp', mode: 'manual', sections: { exec: 'OWNER edits' }, pending: true }]]);
    const c = makeScreen(srvC, { sharedLocal: sharedC });
    await c.ctl.ready; await c.runTimers();
    ok(!!c.doc.querySelector('[data-plan-hold="conflict"]'), 'a changed draft: he is asked');
    c.doc.querySelector('[data-act="hold-yes"]').click();
    await c.runTimers();
    eq(srvC.plans.get('jane').summary, 'OWNER edits', '"Use this device\'s words" saves them into the draft');
  }

  section('18. V1-3: a first draft that reached the account while the page closed is not offered again');
  {
    const srv = makeServer({ me: ownerMe });
    srv.add({ id: 'p1', status: 'draft', summary: 'first words', created_by: OWNER, details: { mode: 'manual', sections: {} } });
    const shared = new Map([['fl_business_plan_draft_v1', { plan_id: null, base: null, mode: 'manual', sections: { exec: 'first words' }, pending: true }]]);
    const scr = makeScreen(srv, { sharedLocal: shared });
    await scr.ctl.ready; await scr.runTimers();
    ok(!scr.doc.querySelector('[data-plan-hold]'), 'nothing is asked: the words are already in the account');
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'first words', 'the draft is open');
    eq([shared.get('fl_business_plan_draft_v1').plan_id, shared.get('fl_business_plan_draft_v1').pending], ['p1', false], 'the device copy now mirrors that draft');
    eq([writes(srv, 'POST').length, srv.plans.size], [0, 1], 'and no duplicate draft is made');

    const srv2 = makeServer({ me: ownerMe });   // someone else's draft with the same words is not taken for his
    srv2.add({ id: 'm1', status: 'draft', summary: 'first words', created_by: MEMBER });
    const shared2 = new Map([['fl_business_plan_draft_v1', { plan_id: null, base: null, mode: 'manual', sections: { exec: 'first words' }, pending: true }]]);
    const s2 = makeScreen(srv2, { sharedLocal: shared2 });
    await s2.ctl.ready; await s2.runTimers();
    ok(!!s2.doc.querySelector('[data-plan-hold="orphan"]'), "a team member's draft does not count: the words are still offered");
  }

  section('19. V1-4: a plan archived somewhere else stops taking this screen\'s words');
  {
    const shared = new Map();
    const srv = makeServer({ me: ownerMe });
    srv.add({ id: 'p1', status: 'active', summary: 'Active', created_by: OWNER });
    const scr = makeScreen(srv, { sharedLocal: shared });
    await scr.ctl.ready; await scr.runTimers();
    srv.plans.get('p1').status = 'archived';   // another device archived it
    typeInto(scr, 'exec', 'after archive');
    await scr.runTimers();
    ok(!!scr.doc.querySelector('[data-plan-hold="orphan"]'), 'the card says the plan is gone and offers a new draft');
    ok(!scr.doc.querySelector('[data-act="archive"]') && !scr.doc.querySelector('[data-act="delete"]'), 'no archive or delete of a plan already archived');
    eq(shared.get('fl_business_plan_draft_v1').pending, true, 'the words are kept on this device');
    const patches = writes(srv, 'PATCH').length;
    scr.doc.querySelector('[data-act="hold-yes"]').click();
    await scr.runTimers();
    eq(writes(srv, 'PATCH').length, patches, 'nothing more is written into the archived plan');
    const post = JSON.parse(writes(srv, 'POST').slice(-1)[0].body);
    eq([post.status, post.summary], ['draft', 'after archive'], 'his words become a new draft');
  }

  section('20. V2-1: words for a brand-new plan survive a failed first save and a switch to another plan');
  {
    const shared = new Map();
    const srv = makeServer({ me: ownerMe });
    srv.add({ id: 'd', status: 'draft', summary: 'Draft', created_by: OWNER });
    srv.add({ id: 'a', status: 'active', summary: 'Active', created_by: OWNER });
    const scr = makeScreen(srv, { sharedLocal: shared });
    await scr.ctl.ready; await scr.runTimers();
    scr.doc.querySelector('[data-act="archive"]').click();
    await scr.runTimers();
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, '', 'after the archive no plan is open');
    srv.postStatus = 503;
    typeInto(scr, 'exec', 'brand new words typed after archive');
    await scr.runTimers();
    ok(/kept on this device/.test(textOf(scr.doc.querySelector('[data-plan-note]'))), 'the failed first save says the text is kept on this device');
    eq([shared.get('fl_business_plan_draft_v1').plan_id, shared.get('fl_business_plan_draft_v1').pending], [null, true], 'the device copy holds them as a new plan, unsaved');
    scr.doc.querySelector('[data-pick="d"]').click();
    await scr.runTimers();
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'Draft', 'the other plan opens');
    eq(keptOf(shared).map(k => [k.plan_id, k.sections.exec]), [[null, 'brand new words typed after archive']], 'the words are kept as an unsaved new plan');
    const note = textOf(scr.doc.querySelector('[data-plan-note]'));
    ok(/new plan/.test(note) && /not saved to your account yet/.test(note) && /kept on this device/.test(note), 'the card says so in plain words');
    ok(/new plan/.test(textOf(scr.doc.querySelector('[data-plan-kept] [data-kept]'))), 'and offers them back as words for a new plan');
    eq(srv.plans.get('d').summary, 'Draft', 'the plan he opened is untouched');

    // the server is back and the page reloads: still offered, then saved on his press
    srv.postStatus = null;
    const back = makeScreen(srv, { sharedLocal: shared });
    await back.ctl.ready; await back.runTimers();
    eq(writes(srv, 'POST').filter(c => /brand new words/.test(c.body)).length, 2, 'only the two failed tries were sent so far (the first save, and the one before the switch)');
    ok(!!back.doc.querySelector('[data-plan-kept] [data-kept]'), 'after a reload the words are still offered');
    clickIf(back.doc.querySelector('[data-plan-kept] [data-kept]'));
    await back.runTimers();
    ok(!!back.doc.querySelector('[data-plan-hold="orphan"]'), 'opening them asks: save as a new draft, or discard');
    eq(back.doc.querySelector('textarea[data-sec="exec"]').value, 'brand new words typed after archive', 'with the words shown');
    clickIf(back.doc.querySelector('[data-act="hold-yes"]'));
    await back.runTimers();
    const made = Array.from(srv.plans.values()).filter(r => r.summary === 'brand new words typed after archive');
    eq(made.map(r => r.status), ['draft'], 'they become a new draft in the account');
    eq(keptOf(shared).length, 0, 'and the kept copy is cleared');
    eq(srv.plans.get('d').summary, 'Draft', 'the other draft is still as it was');

    // the same after "Delete plan" when another draft remains; and "Discard them" asks first
    const shared2 = new Map();
    const srv2 = makeServer({ me: ownerMe });
    srv2.add({ id: 'd', status: 'draft', summary: 'Draft', created_by: OWNER });
    srv2.add({ id: 'a', status: 'active', summary: 'Active', created_by: OWNER });
    const answers = { confirm: true };
    const s2 = makeScreen(srv2, { sharedLocal: shared2 });
    s2.win.confirm = () => answers.confirm;
    await s2.ctl.ready; await s2.runTimers();
    s2.doc.querySelector('[data-act="delete"]').click();
    await s2.runTimers();
    srv2.postStatus = 503;
    typeInto(s2, 'team', 'typed after delete');
    await s2.runTimers();
    s2.doc.querySelector('[data-pick="d"]').click();
    await s2.runTimers();
    eq(keptOf(shared2).map(k => k.sections.team), ['typed after delete'], 'after a delete the new words are kept the same way');
    clickIf(s2.doc.querySelector('[data-plan-kept] [data-kept]'));
    await s2.runTimers();
    eq(s2.doc.querySelector('textarea[data-sec="team"]').value, 'typed after delete', 'the same visit: the words are shown when he opens them');
    answers.confirm = false;
    clickIf(s2.doc.querySelector('[data-act="hold-no"]'));
    await s2.runTimers();
    eq(keptOf(shared2).length, 1, '"Discard them" asks first; "Cancel" keeps the words');
    answers.confirm = true;
    clickIf(s2.doc.querySelector('[data-act="hold-no"]'));
    await s2.runTimers();
    eq(keptOf(shared2).length, 0, '"OK" discards them');
    eq(s2.doc.querySelector('textarea[data-sec="exec"]').value, 'Draft', 'and the open plan is back on the screen');
    eq(shared2.get('fl_business_plan_draft_v1').plan_id, 'd', "the open plan's own device copy was not touched by the discard");

    // two different sets of new words: both are kept (the second never replaces the first)
    const shared3 = new Map();
    const srv3 = makeServer({ me: ownerMe });
    srv3.add({ id: 'd1', status: 'draft', summary: 'One', created_by: OWNER });
    srv3.add({ id: 'd2', status: 'draft', summary: 'Two', created_by: OWNER });
    srv3.add({ id: 'd3', status: 'draft', summary: 'Three', created_by: OWNER });
    const s3 = makeScreen(srv3, { sharedLocal: shared3 });
    await s3.ctl.ready; await s3.runTimers();
    for (const words of ['first new words', 'second new words']) {
      srv3.postStatus = null;
      s3.doc.querySelector('[data-act="archive"]').click();
      await s3.runTimers();
      srv3.postStatus = 503;
      typeInto(s3, 'exec', words);
      await s3.runTimers();
      s3.doc.querySelector('[data-pick]').click();
      await s3.runTimers();
    }
    eq(keptOf(shared3).map(k => k.sections.exec).sort(), ['first new words', 'second new words'], 'two sets of new words are both kept');
    eq(s3.doc.querySelectorAll('[data-plan-kept] [data-kept]').length, 2, 'and both are offered');
  }

  section('21. V2-2: a save the server refuses for good says so, keeps the words, and never traps the person');
  {
    const shared = new Map();
    const srv = makeServer({ me: memberMe });
    srv.add({ id: 'a', status: 'active', summary: 'Active', created_by: OWNER });
    srv.add({ id: 'j', status: 'draft', summary: 'My draft', created_by: MEMBER });
    const scr = makeScreen(srv, { sharedLocal: shared });
    await scr.ctl.ready; await scr.runTimers();
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'My draft', 'she opens her own draft');
    srv.patchStatus = 403;
    typeInto(scr, 'exec', 'words the server refuses');
    await scr.runTimers();
    const refused = textOf(scr.doc.querySelector('[data-plan-note]'));
    ok(/do not have permission to save this plan/.test(refused), 'the card says plainly she does not have permission to save this plan');
    ok(/kept on this device/.test(refused), 'and that her words are kept on this device');
    ok(/kept on this device/.test(textOf(scr.$('bp-persist'))), 'the badge never claims an account save');
    eq([shared.get('fl_business_plan_draft_v1').pending, shared.get('fl_business_plan_draft_v1').sections.exec], [true, 'words the server refuses'], 'the device copy holds them, unsaved');
    eq(writes(srv, 'PATCH').length, 1, 'one save was tried');
    scr.doc.querySelector('[data-pick="a"]').click();
    await scr.runTimers();
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'Active', 'she is not stuck: the other plan opens');
    eq(writes(srv, 'PATCH').length, 1, 'the refused save is not sent again by the switch');
    const left = textOf(scr.doc.querySelector('[data-plan-note]'));
    ok(/do not have permission/.test(left) && /kept on this device/.test(left), 'the card repeats why, and that the words are kept');
    ok(!/when you are connected/.test(left), 'she is never told to wait for a connection she already has');
    eq(keptOf(shared).map(k => [k.plan_id, k.sections.exec]), [['j', 'words the server refuses']], 'the words are kept for her draft');

    // she opens them again: they can become a draft of her own (the server will not take them in that plan)
    clickIf(scr.doc.querySelector('[data-plan-kept] [data-kept]'));
    await scr.runTimers();
    ok(!!scr.doc.querySelector('[data-plan-hold="orphan"]'), 'opened again, the words are offered as a new draft or to discard');
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'words the server refuses', 'and shown');
    clickIf(scr.doc.querySelector('[data-act="hold-yes"]'));
    await scr.runTimers();
    const mineNow = Array.from(srv.plans.values()).filter(r => r.summary === 'words the server refuses');
    eq(mineNow.map(r => [r.status, r.created_by]), [['draft', MEMBER]], 'her press saves them as a new draft of her own');
    eq(keptOf(shared).length, 0, 'and the kept copy is cleared');
    eq(srv.plans.get('j').summary, 'My draft', 'the plan that refused them is unchanged');

    // a reload after the switch: the words are still on this device, and on the screen or offered
    const sharedR = new Map();
    const srvR = makeServer({ me: memberMe });
    srvR.add({ id: 'a', status: 'active', summary: 'Active', created_by: OWNER });
    srvR.add({ id: 'j', status: 'draft', summary: 'My draft', created_by: MEMBER });
    const r1 = makeScreen(srvR, { sharedLocal: sharedR });
    await r1.ctl.ready; await r1.runTimers();
    srvR.patchStatus = 403;
    typeInto(r1, 'exec', 'refused, then a switch and a reload');
    await r1.runTimers();
    r1.doc.querySelector('[data-pick="a"]').click();
    await r1.runTimers();
    eq(r1.doc.querySelector('textarea[data-sec="exec"]').value, 'Active', 'the switch went through');
    const r2 = makeScreen(srvR, { sharedLocal: sharedR });
    await r2.ctl.ready; await r2.runTimers();
    ok(/refused, then a switch and a reload/.test(JSON.stringify(Array.from(sharedR.entries()))), 'after a switch and a reload the words are still on this device');
    ok(!!r2.doc.querySelector('[data-plan-kept] [data-kept]') || r2.doc.querySelector('textarea[data-sec="exec"]').value === 'refused, then a switch and a reload'
      || !!r2.doc.querySelector('[data-plan-hold]'), 'and they are on the screen or offered');
    ok(!/when you are connected/.test(textOf(r2.doc.querySelector('[data-plan-note]'))), 'and nobody is told to wait for a connection');

    // archiving a plan whose last words the server would not take keeps those words too
    const sharedA = new Map();
    const srvA = makeServer({ me: ownerMe });
    srvA.add({ id: 'p1', status: 'draft', summary: 'S', created_by: OWNER });
    const a1 = makeScreen(srvA, { sharedLocal: sharedA });
    await a1.ctl.ready; await a1.runTimers();
    srvA.patchFail = (data) => ('summary' in data ? 422 : null);
    typeInto(a1, 'exec', 'words the archive must not drop');
    await a1.runTimers();
    a1.doc.querySelector('[data-act="archive"]').click();
    await a1.runTimers();
    eq(srvA.plans.get('p1').status, 'archived', 'the archive itself went through');
    eq(keptOf(sharedA).map(k => k.sections.exec), ['words the archive must not drop'], 'and the words it could not save are kept');
    ok(!!a1.doc.querySelector('[data-plan-kept] [data-kept]'), 'and offered');
  }

  section('22. kept words reach the page as text (the five-character escaper)');
  {
    const shared = new Map();
    const srv = makeServer({ me: ownerMe });
    srv.add({ id: 'd', status: 'draft', summary: 'Draft', title: '<b>T</b> & "q" \'a\'', created_by: OWNER });
    srv.add({ id: 'a', status: 'active', summary: 'Active', created_by: OWNER });
    const scr = makeScreen(srv, { sharedLocal: shared });
    await scr.ctl.ready; await scr.runTimers();
    scr.doc.querySelector('[data-act="archive"]').click();
    await scr.runTimers();
    srv.postStatus = 503;
    const nasty = '<img src=x onerror=alert(1)> & "q" \'a\'';
    typeInto(scr, 'exec', nasty);
    await scr.runTimers();
    scr.doc.querySelector('[data-pick="d"]').click();
    await scr.runTimers();
    const kept = scr.doc.querySelector('[data-plan-kept]');
    ok(!!kept && textOf(kept).indexOf(nasty.slice(0, 20)) >= 0, 'the offer names the words');
    ok(!scr.doc.querySelector('#bp-plan img'), 'and no markup from them reaches the card');

    // a stored copy from this device is still only data: a key, an id or a title never becomes markup
    const srv2 = makeServer({ me: ownerMe });
    srv2.add({ id: 'd', status: 'draft', summary: 'Draft', title: '<i>T</i> & "q" \'a\'', created_by: OWNER });
    srv2.add({ id: 'a', status: 'active', summary: 'Active', created_by: OWNER });
    const s2 = makeScreen(srv2, { local: { fl_business_plan_unsaved_v1: { items: [
      { key: '"><img src=x>', plan_id: 'd', base: null, mode: 'manual', sections: { exec: 'kept for d' }, saved_at: '2026-12-01T00:00:00.000Z' },
      { key: 'gone:1', plan_id: 'zz<i>', base: null, mode: 'manual', sections: { exec: 'kept for a plan that is gone' }, saved_at: '2026-12-01T00:00:00.000Z' }] } } });
    await s2.ctl.ready; await s2.runTimers();
    ok(!s2.doc.querySelector('#bp-plan img') && !s2.doc.querySelector('#bp-plan i'), 'a stored key, id or plan title never becomes markup');
    const btns = Array.from(s2.doc.querySelectorAll('[data-plan-kept] [data-kept]'));
    eq(btns.length, 2, 'both stored copies are offered');
    ok(btns.some(b => textOf(b).indexOf('<i>T</i> & "q" \'a\'') >= 0), 'the offer names the plan by its title, as text');
    const goneBtn = btns.filter(b => /gone/.test(textOf(b)))[0];
    ok(!!goneBtn, 'words whose plan is gone are offered as such');
    clickIf(goneBtn);
    await s2.runTimers();
    ok(!!s2.doc.querySelector('[data-plan-hold="orphan"]'), 'and can be saved as a new draft or discarded');
    eq(s2.doc.querySelector('textarea[data-sec="exec"]').value, 'kept for a plan that is gone', 'with the words shown');
  }

  section('23. the page loads this file and mounts the screen');
  {
    const tags = SCREEN.match(/<script[^>]*src="[^"]*"[^>]*>/g) || [];
    const srcs = tags.map(t => /src="([^"]*)"/.exec(t)[1]);
    const mine = srcs.filter(s => s.split('?')[0] === '../../../shared/fl-api-plans.js');
    eq(mine.length, 1, 'the page has one script tag for shared/fl-api-plans.js');
    const order = ['fl-auth.js', 'fl-api.js', 'fl-state.js', 'fl-api-plans.js'].map(f => srcs.findIndex(s => s.split('?')[0] === '../../../shared/' + f));
    ok(order.every(i => i >= 0) && order.join() === order.slice().sort((x, y) => x - y).join(), 'after fl-auth.js, fl-api.js and fl-state.js');
    const token = s => (/\?v=([^"&]+)/.exec(s || '') || [])[1];
    const sibling = srcs.filter(s => s.split('?')[0] === '../../../shared/fl-api.js')[0];
    ok(!!token(sibling) && token(mine[0]) === token(sibling), 'with the same cache token as its sibling script tags');
    ok(/window\.FLPlanScreen\.mount\(\);/.test(SCREEN), 'the page mounts the screen');
    ok(!/var MODE_KEY='fl_bizplan_mode'/.test(SCREEN) && !/function saveState\(\)/.test(SCREEN), 'the old inline controller is gone (it saved to the tile, not to the plan lenders see)');
    ok(/tcc:viewcfg:request/.test(SCREEN) && /d\.type==='tcc:viewcfg'/.test(SCREEN), 'the view-config lines are kept');
    ok(/The plan the owner marks as the one lenders see <b>feeds your Lender Packet<\/b>/.test(SCREEN) && !/link in progress/.test(SCREEN), 'the banner says which plan feeds the Lender Packet');
    ok(/Manual edits save to your account's plan and stay put\./.test(SCREEN) && !/save to this tile/.test(SCREEN), "the note says edits save to the account's plan");
    ok(/FLSettings\.mount\(\{tileId:'business-plan'\}\)/.test(SCREEN), 'the tile settings mount is untouched');

    // the page's own inline script, run as the browser runs it (after the shared files)
    const inline = (SCREEN.match(/<script>[\s\S]*?<\/script>/g) || []).map(s => s.replace(/^<script>|<\/script>$/g, ''));
    const mountScript = inline.filter(s => /FLPlanScreen/.test(s))[0] || '';
    const srv = makeServer({ me: ownerMe });
    srv.add({ id: 'p1', status: 'active', summary: 'Page words', created_by: OWNER });
    const scr = makeScreen(srv, { pageScript: mountScript });
    await scr.runTimers();
    ok(!!scr.$('bp-plan'), 'run on the page, the script draws the plan card');
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'Page words', "and the account's plan is on the screen");
    typeInto(scr, 'team', 'typed on the page');
    await scr.runTimers();
    eq(srv.plans.get('p1').details.sections.team, 'typed on the page', 'typing on the page saves to the plan lenders see (not to the tile)');
    ok(!scr.stateCalls.some(c => c[0] === 'save' && c[1] === 'business_plan'), 'and nothing is written to the old tile-state copy');
    ok(scr.win.posted.some(m => m && m.type === 'tcc:viewcfg:request'), 'the view-config request is still sent');

    const bare = makeScreen(makeServer({ me: ownerMe }), { pageScript: mountScript, noPlansFile: true });
    await bare.runTimers();
    ok(/did not finish loading/.test(textOf(bare.$('bp-body'))), 'if the shared file did not load, the page says so in plain words instead of failing silently');
    ok(bare.win.posted.some(m => m && m.type === 'tcc:viewcfg:request'), 'and the rest of the page script still runs');
  }

  section('24. more rules for kept words');
  {
    const KEPT = 'fl_business_plan_unsaved_v1';
    // nowhere to keep them (the browser refuses the write): the plan stays open, as before
    const sharedA = new Map();
    const srvA = makeServer({ me: ownerMe });
    srvA.add({ id: 'd', status: 'draft', summary: 'Draft', created_by: OWNER });
    srvA.add({ id: 'a', status: 'active', summary: 'Active', created_by: OWNER });
    const a = makeScreen(srvA, { sharedLocal: sharedA });
    await a.ctl.ready; await a.runTimers();
    srvA.patchStatus = 503;
    typeInto(a, 'exec', 'cannot be kept elsewhere');
    await a.runTimers();
    const origSet = a.win.FLState.setLocal;
    a.win.FLState.setLocal = (k, v) => { if (k !== KEPT) origSet(k, v); };
    a.doc.querySelector('[data-pick="d"]').click();
    await a.runTimers();
    eq(a.doc.querySelector('textarea[data-sec="exec"]').value, 'cannot be kept elsewhere', 'when the words cannot be kept, the plan stays open with them on the screen');
    ok(/not saved to your account yet/.test(textOf(a.doc.querySelector('[data-plan-note]'))), 'and the card says why');
    eq([sharedA.get('fl_business_plan_draft_v1').plan_id, sharedA.get('fl_business_plan_draft_v1').pending, sharedA.get('fl_business_plan_draft_v1').sections.exec],
      ['a', true, 'cannot be kept elsewhere'], 'the device copy still holds them for plan a');

    // a reload that opens the plan the kept words belong to asks at once; "Discard them" asks first
    const answers = { confirm: false };
    const srvB = makeServer({ me: ownerMe });
    const rowB = srvB.add({ id: 'a', status: 'active', summary: 'Active', created_by: OWNER });
    // BW1: the entry carries the plan's updated_at as its base (as keptPut always stores it); this
    // fixture used base:null, which now reads as "cannot tell whether the plan changed" (see 25)
    const sharedB = new Map([[KEPT, { items: [{ key: 'k1', plan_id: 'a', base: rowB.updated_at, mode: 'manual', sections: { exec: 'kept for the active plan' }, saved_at: '2026-12-01T00:00:00.000Z' }] }]]);
    const b = makeScreen(srvB, { sharedLocal: sharedB });
    b.win.confirm = () => answers.confirm;
    await b.ctl.ready; await b.runTimers();
    ok(!!b.doc.querySelector('[data-plan-hold="kept"]'), 'the card asks about the kept words as soon as their plan opens');
    eq(b.doc.querySelector('textarea[data-sec="exec"]').value, 'kept for the active plan', 'and shows them');
    ok(b.doc.querySelector('textarea[data-sec="exec"]').hasAttribute('readonly'), 'read-only until he decides');
    eq(writes(srvB, 'PATCH').length, 0, 'nothing is written before the answer');
    b.doc.querySelector('[data-act="hold-no"]').click();
    await b.runTimers();
    eq(keptOf(sharedB).length, 1, '"Cancel" on the confirm keeps them');
    answers.confirm = true;
    b.doc.querySelector('[data-act="hold-no"]').click();
    await b.runTimers();
    eq([keptOf(sharedB).length, b.doc.querySelector('textarea[data-sec="exec"]').value, srvB.plans.get('a').summary], [0, 'Active', 'Active'], '"OK" discards them and the plan is as the account has it');

    // kept words the account already has are not offered again
    const srvC = makeServer({ me: ownerMe });
    srvC.add({ id: 'a', status: 'active', summary: 'Same words', created_by: OWNER });
    const sharedC = new Map([[KEPT, { items: [{ key: 'k1', plan_id: 'a', base: null, mode: 'manual', sections: { exec: 'Same words' }, saved_at: '2026-12-01T00:00:00.000Z' }] }]]);
    const c = makeScreen(srvC, { sharedLocal: sharedC });
    await c.ctl.ready; await c.runTimers();
    ok(!c.doc.querySelector('[data-plan-hold]') && !c.doc.querySelector('[data-plan-kept]'), 'words the account already has are not offered again');
    eq(keptOf(sharedC).length, 0, 'and their kept copy is cleared');

    // "Save it to my account as a draft" is not trapped by words the server refused for good
    const srvD = makeServer({ me: memberMe });
    const j = srvD.add({ id: 'j', status: 'draft', summary: 'My draft', created_by: MEMBER });
    const sharedD = new Map([['fl_business_plan_draft_v1', { plan_id: 'j', base: j.updated_at, mode: 'manual', sections: { exec: 'pending words for j' }, pending: true }]]);
    srvD.patchStatus = 403;
    const d = makeScreen(srvD, { sharedLocal: sharedD, tileState: { mode: 'manual', sections: { exec: 'old notes' } } });
    await d.ctl.ready; await d.runTimers();
    eq(writes(srvD, 'PATCH').length, 1, 'the pending words were tried once and refused');
    ok(!!d.doc.querySelector('[data-plan-hold="earlier"]'), 'the earlier notes are offered');
    d.doc.querySelector('[data-act="hold-yes"]').click();
    await d.runTimers();
    eq(writes(srvD, 'PATCH').length, 1, 'the refused words are not sent again');
    eq(writes(srvD, 'POST').map(p => JSON.parse(p.body).summary), ['old notes'], 'her notes become her draft: she is not stuck');
    eq(keptOf(sharedD).map(k => [k.plan_id, k.sections.exec, k.refused]), [['j', 'pending words for j', true]], 'and the refused words are kept for their plan');
    const noteD = textOf(d.doc.querySelector('[data-plan-note]'));
    ok(/do not have permission/.test(noteD) && /kept on this device/.test(noteD) && !/when you are connected/.test(noteD), 'the card says why, in plain words');
    ok(!!d.doc.querySelector('[data-plan-kept] [data-kept]'), 'and offers them');

    // a new plan's unsaved words are never replaced by other kept words being saved
    const srvE = makeServer({ me: ownerMe });
    srvE.add({ id: 'a', status: 'active', summary: 'Active', created_by: OWNER });
    const sharedE = new Map([[KEPT, { items: [{ key: 'k0', plan_id: null, base: null, mode: 'manual', sections: { exec: 'older new words' }, saved_at: '2026-12-01T00:00:00.000Z' }] }]]);
    const e = makeScreen(srvE, { sharedLocal: sharedE });
    await e.ctl.ready; await e.runTimers();
    e.doc.querySelector('[data-act="archive"]').click();
    await e.runTimers();
    srvE.postStatus = 503;
    typeInto(e, 'exec', 'newer new words');
    await e.runTimers();
    e.doc.querySelector('[data-plan-kept] [data-kept]').click();
    await e.runTimers();
    e.doc.querySelector('[data-act="hold-yes"]').click();
    await e.runTimers();
    const devE = sharedE.get('fl_business_plan_draft_v1');
    eq([devE.plan_id, devE.pending, devE.sections.exec], [null, true, 'older new words'], 'the words he chose to save wait in the device copy (the account could not take them)');
    eq(keptOf(sharedE).map(k => k.sections.exec), ['newer new words'], 'and the words that were on the screen are kept, not replaced');
    srvE.postStatus = null;
    e.win.fire('online');
    await e.runTimers();
    clickIf(e.doc.querySelector('[data-plan-kept] [data-kept]'));
    await e.runTimers();
    clickIf(e.doc.querySelector('[data-act="hold-yes"]'));
    await e.runTimers();
    eq(Array.from(srvE.plans.values()).filter(r => r.status === 'draft').map(r => r.summary).sort(), ['newer new words', 'older new words'], 'once connected both become drafts');
    eq(keptOf(sharedE).length, 0, 'and nothing is left waiting');

    // discarding kept words never marks the open plan's own unsaved words as saved
    const srvG = makeServer({ me: ownerMe });
    srvG.add({ id: 'a', status: 'active', summary: 'Active', created_by: OWNER });
    const sharedG = new Map([[KEPT, { items: [{ key: 'k0', plan_id: null, base: null, mode: 'manual', sections: { exec: 'to be discarded' }, saved_at: '2026-12-01T00:00:00.000Z' }] }]]);
    const g = makeScreen(srvG, { sharedLocal: sharedG });
    await g.ctl.ready; await g.runTimers();
    srvG.patchStatus = 503;
    typeInto(g, 'exec', 'unsaved in the open plan');
    await g.runTimers();
    g.doc.querySelector('[data-plan-kept] [data-kept]').click();
    await g.runTimers();
    eq(g.doc.querySelector('textarea[data-sec="exec"]').value, 'to be discarded', 'the kept words are shown');
    g.doc.querySelector('[data-act="hold-no"]').click();
    await g.runTimers();
    const devG = sharedG.get('fl_business_plan_draft_v1');
    eq([devG.plan_id, devG.pending, devG.sections.exec], ['a', true, 'unsaved in the open plan'], "after the discard the open plan's unsaved words are still marked unsaved on this device");
    eq([keptOf(sharedG).length, g.doc.querySelector('textarea[data-sec="exec"]').value], [0, 'unsaved in the open plan'], 'and are back on the screen');

    // an id reaches an attribute through the escaper too
    const srvF = makeServer({ me: ownerMe });
    const badId = 'x" onmouseover="alert(1)';
    srvF.add({ id: badId, status: 'draft', summary: 'Draft', created_by: OWNER });
    srvF.add({ id: 'a', status: 'active', summary: 'Active', created_by: OWNER });
    const f = makeScreen(srvF);
    await f.ctl.ready; await f.runTimers();
    const picks = Array.from(f.doc.querySelectorAll('[data-pick]'));
    ok(picks.some(p => p.getAttribute('data-pick') === badId) && picks.every(p => !p.hasAttribute('onmouseover')), 'a plan id is an attribute value, never markup');
  }

  section('25. BW1: kept words never silently replace newer text saved to their plan since');
  {
    const shared = new Map();
    const srv = makeServer({ me: memberMe });
    srv.add({ id: 'd1', status: 'draft', summary: 'first draft', created_by: MEMBER });
    srv.add({ id: 'd2', status: 'draft', summary: 'second draft', created_by: MEMBER });
    const scr = makeScreen(srv, { sharedLocal: shared });
    await scr.ctl.ready; await scr.runTimers();
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'second draft', 'her newest draft opens');
    srv.patchStatus = 500;
    typeInto(scr, 'exec', 'old words typed on device 1');
    await scr.runTimers();
    scr.doc.querySelector('[data-pick="d1"]').click();
    await scr.runTimers();
    eq(keptOf(shared).map(k => [k.plan_id, k.base === srv.plans.get('d2').updated_at]), [['d2', true]], 'the words are kept for d2 with d2\'s updated_at as their base');
    // the plan changes in the account afterwards (her other device, or the owner)
    srv.patchStatus = null;
    srv.handle('PATCH', '/api/business-plans/d2', JSON.stringify({ summary: 'NEWER words saved later elsewhere' }));
    // the same visit: the list this screen read is old, so the check happens when she presses
    clickIf(scr.doc.querySelector('[data-plan-kept] [data-kept]'));
    await scr.runTimers();
    ok(!!scr.doc.querySelector('[data-plan-hold="kept"]'), 'from the old list the plan looks unchanged, so "Put them back" is offered');
    clickIf(scr.doc.querySelector('[data-act="hold-yes"]'));
    await scr.runTimers();
    eq(srv.plans.get('d2').summary, 'NEWER words saved later elsewhere', 'pressing it checks the account first: the newer text is not replaced');
    ok(!!scr.doc.querySelector('[data-plan-hold="kept_changed"]'), 'and the card says the plan has changed since');
    ok(/has changed in your account since/.test(textOf(scr.doc.querySelector('[data-plan-hold]'))), 'in plain words');
    eq(keptOf(shared).length, 1, 'the words are still kept');
    clickIf(scr.doc.querySelector('[data-act="hold-later"]'));
    await scr.runTimers();
    eq(scr.doc.querySelector('textarea[data-sec="exec"]').value, 'NEWER words saved later elsewhere', '"Not now" shows the plan as the account has it');
    ok(!!scr.doc.querySelector('[data-plan-kept] [data-kept]'), 'and the words stay listed on the card');

    // a reload: the plan changed since the words were kept, so the card says so at once
    const back = makeScreen(srv, { sharedLocal: shared });
    await back.ctl.ready; await back.runTimers();
    clickIf(back.doc.querySelector('[data-plan-kept] [data-kept]'));
    await back.runTimers();
    ok(!!back.doc.querySelector('[data-plan-hold="kept_changed"]'), 'after a reload the changed plan is named at once (no "Put them back")');
    ok(!back.doc.querySelector('[data-plan-hold="kept"]'), 'and nothing offers to replace the newer text');
    eq(back.doc.querySelector('textarea[data-sec="exec"]').value, 'old words typed on device 1', 'the kept words are shown');
    ok(/can be seen by the account owner/.test(textOf(back.doc.querySelector('#bp-plan'))), 'a member is told a new draft can be seen by the owner');
    const posts0 = writes(srv, 'POST').length;
    clickIf(back.doc.querySelector('[data-act="hold-yes"]'));
    await back.runTimers();
    eq(writes(srv, 'POST').slice(posts0).map(p => JSON.parse(p.body).summary), ['old words typed on device 1'], '"Save them as a new draft" makes a new draft of them');
    eq(srv.plans.get('d2').summary, 'NEWER words saved later elsewhere', 'and the newer text in d2 survives');
    eq(keptOf(shared).length, 0, 'the kept copy is cleared once the account has them');

    // a kept entry whose base cannot be read is treated as changed, never put back unseen
    const srvN = makeServer({ me: ownerMe });
    srvN.add({ id: 'a', status: 'active', summary: 'Active', created_by: OWNER });
    const sharedN = new Map([['fl_business_plan_unsaved_v1', { items: [{ key: 'k1', plan_id: 'a', base: null, mode: 'manual', sections: { exec: 'kept, base unknown' }, saved_at: '2026-12-01T00:00:00.000Z' }] }]]);
    const n = makeScreen(srvN, { sharedLocal: sharedN });
    await n.ctl.ready; await n.runTimers();
    ok(!!n.doc.querySelector('[data-plan-hold="kept_changed"]'), 'base unknown: the card asks as for a changed plan');
    n.doc.querySelector('[data-act="hold-no"]').click();
    await n.runTimers();
    eq([keptOf(sharedN).length, srvN.plans.get('a').summary], [0, 'Active'], '"Discard them" (confirmed) drops the words; the plan keeps its text');
  }

  section('26. BW2: words never land in the shared signed-out copy, nor reach the next person on the browser');
  {
    const b64 = (s) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const tok = (sub) => b64('{"alg":"ES256"}') + '.' + b64(JSON.stringify({ sub, exp: 4102444800 })) + '.sig';
    const store = new Map([['fl_auth_token', tok(OWNER)], ['fl_auth_email', 'owner@rivergate.example']]);
    const anonKeys = () => Array.from(store.keys()).filter(k => /::anon$/.test(k) && /business_plan/.test(k));
    const srv = makeServer({ me: ownerMe });
    srv.add({ id: 'd', status: 'draft', summary: 'Account words', created_by: OWNER });
    const a = makeScreen(srv, { store, realState: true });
    await a.ctl.ready; await a.runTimers();
    eq(a.doc.querySelector('textarea[data-sec="exec"]').value, 'Account words', 'the owner opens his draft (real per-person copies)');
    typeInto(a, 'exec', 'private words typed before the session ended');
    // the session ends on its own before the save goes out: token and address gone, the expiry note left
    store.delete('fl_auth_token'); store.delete('fl_auth_email'); store.set('fl_auth_ended', '1');
    await a.runTimers();
    eq(anonKeys(), [], 'the failed save writes nothing into the shared signed-out copy');
    const own = JSON.parse(store.get('fl_business_plan_draft_v1::' + OWNER) || 'null') || {};
    eq([own.plan_id, own.pending, (own.sections || {}).exec], ['d', true, 'private words typed before the session ended'], 'his words are in his own copy, marked unsaved');
    typeInto(a, 'exec', 'typed after the end');
    await a.runTimers();
    eq(anonKeys(), [], 'typing after the end writes nothing there either');
    ok(/no longer signed in/.test(textOf(a.doc.querySelector('[data-plan-note]'))), 'and the card says nothing more can be kept until he signs in');
    ok(a.doc.querySelector('textarea[data-sec="exec"]').hasAttribute('readonly'), 'typing stops');
    eq(a.doc.querySelector('textarea[data-sec="exec"]').value, 'private words typed before the session ended', 'the screen shows the words that are kept, not the stray keystroke');
    // a new page on the same browser with nobody signed in (the demo entry, the screen by its own address)
    const anon = makeScreen(srv, { store, realState: true });
    await anon.ctl.ready; await anon.runTimers();
    const anonText = anon.doc.querySelector('textarea[data-sec="exec"]').value;
    ok(!/private words|typed after the end|Account words/.test(anonText), 'the next signed-out visitor never sees his words (' + JSON.stringify(anonText) + ')');
    // he signs back in on the same browser: his words go to his plan
    store.delete('fl_auth_ended'); store.set('fl_auth_token', tok(OWNER)); store.set('fl_auth_email', 'owner@rivergate.example');
    const again = makeScreen(srv, { store, realState: true });
    await again.ctl.ready; await again.runTimers();
    eq(srv.plans.get('d').summary, 'private words typed before the session ended', 'on his return the words reach his plan');
    // RB2: the first page, kept without a reload, lifts its lock once the same person is back
    ok(/no longer signed in/.test(textOf(a.doc.querySelector('[data-plan-note]'))), 'the first page still shows the lock before anything tells it');
    a.win.fire('storage');
    await a.runTimers();
    ok(!/no longer signed in/.test(textOf(a.doc.querySelector('[data-plan-note]'))), 'RB2: a storage event with the same person back clears the signed-out note');
    ok(!a.doc.querySelector('textarea[data-sec="exec"]').hasAttribute('readonly'), 'RB2: and typing works again');
    // the signed-out page (opened for nobody) stays locked for the owner's words
    ok(anon.doc.querySelector('textarea[data-sec="exec"]').hasAttribute('readonly') || !/private words/.test(anon.doc.querySelector('textarea[data-sec="exec"]').value), 'the page opened for nobody does not take up his words');
    // someone else signing in does not lift the first page's lock
    const b2 = makeServer({ me: ownerMe });
    const other = makeScreen(b2, { store: new Map([['fl_auth_token', tok(OWNER)]]), realState: true });
    await other.ctl.ready; await other.runTimers();
    other.store.set('fl_auth_token', tok(MEMBER));
    typeInto(other, 'exec', 'x');
    await other.runTimers();
    ok(/no longer signed in/.test(textOf(other.doc.querySelector('[data-plan-note]'))), 'another person at the browser locks the page');
    other.win.fire('storage');
    await other.runTimers();
    ok(/no longer signed in/.test(textOf(other.doc.querySelector('[data-plan-note]'))), 'and a storage event for that other person keeps it locked');
  }

  section('27. BW3 / B7: a failed delete keeps unsaved words unsaved; the badge stays truthful after a failed save');
  {
    const shared = new Map();
    const srv = makeServer({ me: ownerMe });
    srv.add({ id: 'd1', status: 'draft', summary: 'first', created_by: OWNER });
    srv.add({ id: 'd2', status: 'draft', summary: 'second', created_by: OWNER });
    const scr = makeScreen(srv, { sharedLocal: shared });
    await scr.ctl.ready; await scr.runTimers();
    srv.patchStatus = 500;
    typeInto(scr, 'exec', 'words the account did not take');
    await scr.runTimers();
    eq(textOf(scr.$('bp-persist')), 'not saved to your account yet: kept on this device', 'B7: after a 500 the badge says the words are not saved');
    typeInto(scr, 'exec', 'words the account did not take!');
    await scr.runTimers();
    eq(textOf(scr.$('bp-persist')), 'not saved to your account yet: kept on this device', 'and keeps saying so while saves keep failing');
    srv.deleteStatus = 500;
    scr.doc.querySelector('[data-act="delete"]').click();
    await scr.runTimers();
    ok(srv.plans.has('d2'), 'the DELETE failed: the plan is still there');
    scr.doc.querySelector('[data-pick="d1"]').click();
    await scr.runTimers();
    eq(keptOf(shared).map(k => [k.plan_id, k.sections.exec]), [['d2', 'words the account did not take!']], 'the switch keeps the unsaved words for d2');
    srv.patchStatus = null; srv.deleteStatus = null;
    const back = makeScreen(srv, { sharedLocal: shared });
    await back.ctl.ready; await back.runTimers();
    ok(!!back.doc.querySelector('[data-plan-kept] [data-kept]'), 'and offers them after a reload');

    // 422, then a save that works: the badge follows the account's answer
    const srv2 = makeServer({ me: ownerMe });
    srv2.add({ id: 'a', status: 'active', summary: 'Active', created_by: OWNER });
    const s2 = makeScreen(srv2);
    await s2.ctl.ready; await s2.runTimers();
    srv2.patchStatus = 422;
    typeInto(s2, 'exec', 'refused value');
    await s2.runTimers();
    eq(textOf(s2.$('bp-persist')), 'not saved to your account yet: kept on this device', 'after a 422 the badge says not saved');
    srv2.patchStatus = null;
    typeInto(s2, 'exec', 'accepted value');
    await s2.runTimers();
    eq(textOf(s2.$('bp-persist')), '✓ saved to your account', 'once a save works the badge says saved');
  }

  section('6. the file follows the board rules');
  {
    ok(!/\?v=/.test(PLANS_SRC), 'no cache-bust token in the new file');
    ok(!/onclick=|onerror=|onchange=/i.test(PLANS_SRC.replace(/\/\*[\s\S]*?\*\//g, '')), 'no inline event handlers');
    ok(!/fetch\(/.test(PLANS_SRC), 'every call goes through the shared API helpers (no hand-rolled fetch)');
    ok(!/startsWith\(/.test(PLANS_SRC), 'no URL compared with startsWith');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.log('  FAIL: crashed: ' + (e && e.stack || e)); process.exit(1); });
