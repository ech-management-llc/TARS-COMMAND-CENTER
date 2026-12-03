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
        wrongly (every server value reaches the page through the five-character escaper). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const API_SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-api.js'), 'utf8');
const PLANS_SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-api-plans.js'), 'utf8');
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
  const S = { plans, calls: [], me: opts.me, listStatus: opts.listStatus || 200, activateStatus: opts.activateStatus, docs: new Map(), uploads: 0 };
  S.add = function (row) { const id = row.id || ('p' + (++n)); const r = Object.assign({ id, tenant_id: TENANT, status: 'draft', details: null, updated_at: '2026-12-0' + (++n) + 'T00:00:00Z' }, row, { id }); plans.set(id, r); return r; };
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
      if (method === 'GET' && !id) return { status: 200, body: Array.from(plans.values()) };
      if (method === 'GET' && m[2]) {
        const row = plans.get(id); if (!row) return { status: 404, body: { detail: 'business plan not found' } };
        const did = row.details && row.details.source_document_id;
        if (!did) return { status: 200, body: { plan_id: id, source_document_id: null, state: 'none', document: null } };
        const d = S.docs.get(did);
        return { status: 200, body: d ? { plan_id: id, source_document_id: did, state: 'attached', document: { id: did, name: d.name, kind: d.kind, uploaded_at: null } }
          : { plan_id: id, source_document_id: did, state: 'removed', document: null } };
      }
      const isOwner = S.me && S.me.role === 'owner';
      if (method === 'POST') {
        if (data.status === 'active' && !isOwner) return { status: 403, body: { detail: 'only the account owner can make a plan the active one lenders see' } };
        return { status: 201, body: S.add(Object.assign({}, data, { id: null, created_by: S.me && S.me.user_id })) };
      }
      const row = plans.get(id);
      if (!row) return { status: 404, body: { detail: 'business plan not found' } };
      if (method === 'PATCH') {
        if (data.status === 'active' && S.activateStatus) return { status: S.activateStatus, body: { detail: 'only the account <b>owner</b> can do that' } };
        if (data.status === 'active') plans.forEach(r => { if (r.status === 'active' && r.id !== id) r.status = 'archived'; });
        Object.assign(row, data);
        return { status: 200, body: Object.assign({}, row) };
      }
      if (method === 'DELETE') { plans.delete(id); return { status: 204, body: null }; }
    }
    return { status: 404, body: { detail: 'Not Found' } };
  };
  return S;
}

function makeScreen(server, opts) {
  opts = opts || {};
  const doc = createDocument(screenBody());
  const store = new Map([['fl_auth_token', 'tok-1']]);
  const timers = [];
  const local = new Map(Object.entries(opts.local || {}));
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
      const r = server.handle((init && init.method) || 'GET', u.pathname + u.search, init && init.body);
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
    },
    addEventListener() {},
  };
  win.window = win;
  win.parent = { postMessage: (m) => win.posted.push(m) };
  win.flAuth = { needsRefresh: () => false };
  win.FLState = {
    local: k => (local.has(k) ? JSON.parse(JSON.stringify(local.get(k))) : null),
    setLocal: (k, v) => { stateCalls.push(['setLocal', k]); local.set(k, JSON.parse(JSON.stringify(v))); },
    save: (key, k, v) => { stateCalls.push(['save', key]); local.set(k, JSON.parse(JSON.stringify(v))); },
    flush: () => { stateCalls.push(['flush']); },
    load: (key) => { stateCalls.push(['load', key]); return Promise.resolve({ value: opts.tileState === undefined ? null : JSON.parse(JSON.stringify(opts.tileState)), source: 'server' }); },
  };
  const ctx = vm.createContext(win);
  vm.runInContext(API_SRC, ctx, { filename: 'fl-api.js' });
  vm.runInContext(PLANS_SRC, ctx, { filename: 'fl-api-plans.js' });
  const ctl = win.FLPlanScreen.mount();
  async function runTimers() { await settle(); while (timers.some(Boolean)) { const t = timers.splice(0); t.forEach(f => f && f()); await settle(); } }
  return { win, doc, ctl, server, local, stateCalls, runTimers, $: id => doc.getElementById(id) };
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
    eq(M.pickPlan(rows, OWNER).id, 'c', 'the active plan shows first, even when a draft is newer');
    eq(M.pickPlan(rows.filter(r => r.id !== 'c'), OWNER).id, 'd', 'no active plan: my newest draft');
    eq(M.pickPlan(rows.filter(r => r.id !== 'c'), 'someone-else').id, 'a', 'no draft of mine: the newest draft');
    eq(M.pickPlan([rows[1]], OWNER), null, 'an archived plan is never picked');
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

  section('3a. an owner: the browser copy becomes the first draft; edits save; activation');
  {
    const srv = makeServer({ me: ownerMe });
    const scr = makeScreen(srv, { local: { fl_business_plan_v1: { mode: 'manual', sections: { exec: 'Ten doors by 2027' } } } });
    await scr.ctl.ready; await scr.runTimers();
    const posts = writes(srv, 'POST');
    eq(posts.length, 1, 'one plan created');
    const body = JSON.parse(posts[0].body);
    eq([body.status, body.summary, body.title], ['draft', 'Ten doors by 2027', 'Business plan'], 'it is a draft carrying the earlier text');
    ok(/saved to your account/.test(textOf(scr.$('bp-persist'))), 'the badge claims a save only after the server said so');
    ok(/Draft/.test(textOf(scr.doc.querySelector('[data-plan-line]'))), 'the card says it is a draft');
    ok(!!scr.doc.querySelector('[data-act="activate"]'), 'the owner sees "Make this the plan lenders see"');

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
  }

  section('3a-2. the earlier screen text moves into the account once, never again');
  {
    const srv = makeServer({ me: ownerMe });
    const scr = makeScreen(srv, { tileState: { mode: 'manual', sections: { risks: 'Rates rise' } } });
    await scr.ctl.ready; await scr.runTimers();
    const posts = writes(srv, 'POST');
    eq(posts.length, 1, 'an empty browser copy: the tile-state row becomes the first draft');
    eq(JSON.parse(posts[0].body).details.sections.risks, 'Rates rise', 'with its text');
    ok(scr.stateCalls.some(c => c[0] === 'save' && c[1] === 'business_plan'), 'the tile-state row is then marked as moved');
    eq(scr.local.get('fl_business_plan_v1').moved_to_plan, true, 'and the device copy mirrors the plan, marked');

    const srv2 = makeServer({ me: ownerMe });   // the plan was archived on another device
    const again = makeScreen(srv2, { local: { fl_business_plan_v1: { mode: 'manual', sections: { exec: 'old words' }, moved_to_plan: true } } });
    await again.ctl.ready; await again.runTimers();
    eq(writes(srv2, 'POST').length, 0, 'a device copy that mirrored a plan is never carried into a new draft');
    eq(again.doc.querySelector('textarea[data-sec="exec"]').value, '', 'and the editor starts empty');

    const srv3 = makeServer({ me: ownerMe });
    const moved = makeScreen(srv3, { tileState: { mode: 'manual', sections: {}, moved_to_plan: true } });
    await moved.ctl.ready; await moved.runTimers();
    eq(writes(srv3, 'POST').length, 0, 'a tile-state row already moved is not moved again');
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
