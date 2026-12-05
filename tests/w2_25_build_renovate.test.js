'use strict';
/* W2-25 — Build & Renovate end to end, run (not grepped). Plain node, no dependencies.
   Run:  node tests/w2_25_build_renovate.test.js   (exit code 1 on failure)

     1. shared/fl-api-reno.js — the pure helpers (estimate, seed plan, line cleaning, money) and the
        API paths it asks for, through a fake flApi.callX; photo upload files and links.
     2. The tile in tests/mini_dom.js: signed out, no access (the frozen words), the escaped project
        list, opening a project (fields filled through .value), the roll-up, withheld actuals, a
        missing database update, Seed line items, Send to Deal Analyzer, saving a new project,
        ?reno_project_id=, and the switched-off design and material parts.
   Made-up data only (the fictitious "Rivergate" set). Nothing reaches a network. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const RENO_SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-api-reno.js'), 'utf8');   // moved out of the tile folder at the wave 2a integration
const TILE = fs.readFileSync(path.join(ROOT, 'layers', 'build-renovate', 'artifact', 'index.html'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }

class FakeStorage {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { const k = Array.from(this.m.keys())[i]; return k === undefined ? null : k; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(k); }
}

function renoWorld(callX, docs) {
  const win = { console, flApi: callX ? { callX } : undefined, flDocuments: docs };
  win.window = win;
  const ctx = vm.createContext(win);
  vm.runInContext(RENO_SRC, ctx, { filename: 'fl-api-reno.js' });
  return win;
}

const P1 = '11111111-aaaa-4aaa-8aaa-000000000001';
const P2 = '11111111-aaaa-4aaa-8aaa-000000000002';
const PROP = '22222222-bbbb-4bbb-8bbb-000000000001';
const J1 = '33333333-cccc-4ccc-8ccc-000000000001';

async function main() {
  // ── 1. fl-api-reno.js ────────────────────────────────────────────────
  section('1. fl-api-reno.js helpers');
  {   // the helper has one home: the tile loads it from shared/, after the shared API helper
    const tag = TILE.search(/<script src="\.\.\/\.\.\/\.\.\/shared\/fl-api-reno\.js(\?v=[^"]*)?"><\/script>/);
    const api = TILE.search(/<script src="\.\.\/\.\.\/\.\.\/shared\/fl-api\.js(\?v=[^"]*)?"><\/script>/);
    ok(api >= 0 && tag > api, 'the tile loads shared/fl-api-reno.js after shared/fl-api.js');
    ok(!/<script src="fl-api-reno\.js/.test(TILE), 'the tile no longer asks for a copy beside it');
    ok(!fs.existsSync(path.join(ROOT, 'layers', 'build-renovate', 'artifact', 'fl-api-reno.js')), 'no second copy of the helper beside the tile');
  }
  {
    const R = renoWorld(null).flReno;
    const proj = { id: P1, name: 'Kitchen', budget: 30000, property_id: PROP, entity_code: 'RIV_A',
      details: { lines: [
        { id: 'cab', label: 'Cabinets', est: 5000 }, { id: 'tile', label: 'Tile', est: 2000.5 },
        { id: 'paint', label: 'Paint', est: null }, { id: 'blank', label: '   ', est: 10 }] } };
    eq(R.estimateFor(proj), { total: 7010.5, basis: 'line items' }, 'line estimates win over the budget');
    eq(R.estimateFor({ budget: 12000, details: { lines: [{ id: 'a', label: 'x', est: null }] } }), { total: 12000, basis: 'project budget' }, 'no line estimate: the budget');
    eq(R.estimateFor({ budget: null }), { total: null, basis: null }, 'neither: unknown, not 0');
    eq(R.estimateEntry(proj, 'Rivergate unit 4'), { id: 'reno-' + P1, total: 7011, basis: 'line items', label: 'Kitchen', property: 'Rivergate unit 4', reno_project_id: P1 },
      'the shared estimate entry carries the real project');
    eq(R.estimateEntry({ id: P2, name: 'x', budget: null }, ''), null, 'no estimate: nothing to send');
    eq(R.estimateEntry({ id: P2, name: 'x', budget: 0 }, ''), null, 'a zero estimate is not sent as a rehab budget');

    const plan = R.seedPlan(proj, [{ id: J1, details: { reno_line_id: 'cab' } }]);
    eq(plan.map(w => w.details.reno_line_id), ['tile', 'paint'], 'seeds only lines with no job and a name');
    eq(plan[0], { reno_project_id: P1, status: 'open', details: { summary: 'Tile', source: 'reno_seed', reno_line_id: 'tile' },
      property_id: PROP, entity_code: 'RIV_A', est_cost: 2000.5 }, 'the estimate rides as est_cost, with the project\'s property and company');
    ok(!('est_cost' in plan[1]), 'an unestimated line opens a job with no est_cost (unknown, never 0)');
    eq(R.seedPlan(proj, [{ details: { reno_line_id: 'cab' } }, { details: { reno_line_id: 'tile' } }, { details: { reno_line_id: 'paint' } }]), [], 'seeding twice opens nothing twice');

    const c = R.cleanLines([{ id: 'cab', label: ' Cabinets ', est: '$5,000', actual: '' }, { label: '', est: '', actual: '' },
      { label: 'Tile', est: '' }, { label: '', est: '40' }, { label: 'Paint', est: '-3' }, { label: 'Trim', est: '1', actual: 'abc' }]);
    eq(c.lines, [{ label: 'Cabinets', est: 5000, id: 'cab', actual_override: null }, { label: 'Tile', est: null }], 'cleaned lines keep ids; no actual key sends no actual');
    eq(c.errors, ['Line 4 needs a name.', 'Line 5: the estimate must be an amount of 0 or more.', 'Line 6: the actual must be an amount of 0 or more.'], 'bad rows are named, not guessed');
    eq([R.money(null), R.money(1234.5), R.money(-20)], ['—', '$1,234.5', '-$20'], 'money: unknown is a dash');
    eq(R.parseMoney('1e13'), { error: true }, 'past the column width is refused');
  }

  section('1b. fl-api-reno.js API paths');
  {
    const calls = [];
    const R = renoWorld(async (m, p, b) => { calls.push([m, p, b]); return { ok: true, status: 200, data: [] }; }).flReno;
    await R.list(); await R.list(PROP); await R.get(P1); await R.rollup(P1); await R.jobs(P1);
    await R.create({ name: 'x' }); await R.update(P1, { status: 'active' }); await R.del(P1); await R.addJob({ reno_project_id: P1 });
    eq(calls.map(c => c[0] + ' ' + c[1]), [
      'GET /api/reno-projects', 'GET /api/reno-projects?property_id=' + PROP, 'GET /api/reno-projects/' + P1,
      'GET /api/reno-projects/' + P1 + '/rollup', 'GET /api/work-orders?reno_project_id=' + P1,
      'POST /api/reno-projects', 'PATCH /api/reno-projects/' + P1, 'DELETE /api/reno-projects/' + P1, 'POST /api/work-orders'],
      'every call goes through flApi.callX to the right route');
    await R.get('a/b?c');
    eq(calls[calls.length - 1][1], '/api/reno-projects/a%2Fb%3Fc', 'ids are encoded');
    const none = renoWorld(null).flReno;
    eq(await none.list(), { ok: false, status: 0, data: null }, 'no API seam: status 0, no throw');
  }

  section('1c. photos: filed as site photos, linked to the property, listed by project');
  {
    const ups = [], links = [];
    const docs = {
      upload: async (f, meta) => { ups.push(meta); return { ok: true, status: 201, data: { id: 'doc-' + ups.length } }; },
      link: async (id, t, tid) => { links.push([id, t, tid]); return { ok: true, status: 201, data: {} }; },
      list: async (q) => ({ ok: true, status: 200, data: [
        { id: 'd1', name: 'before.jpg', notes: 'Build & Renovate project ' + P1 },
        { id: 'd2', name: 'other.jpg', notes: 'Build & Renovate project ' + P2 },
        { id: 'd3', name: 'loose.jpg', notes: null }] })
    };
    const R = renoWorld(null, docs).flReno;
    eq(await R.uploadPhoto({ name: 'a.jpg' }, { id: P1, property_id: PROP, entity_code: 'RIV_A' }), { ok: true, status: 201, linked: true }, 'stored and linked');
    eq(ups[0], { kind: 'site_photo', notes: 'Build & Renovate project ' + P1, entity_code: 'RIV_A' }, 'kind site_photo, tagged with the project');
    eq(links[0], ['doc-1', 'property', PROP], 'linked to the project\'s property');
    eq(await R.uploadPhoto({ name: 'b.jpg' }, { id: P2 }), { ok: true, status: 201, linked: false }, 'no property: stored, no link');
    eq(links.length, 1, 'and no link was asked for');
    const listed = await R.photos({ id: P1 });
    eq(listed.data.map(d => d.name), ['before.jpg'], 'the list shows this project\'s photos only');
    const failing = renoWorld(null, { upload: async () => ({ ok: false, status: 413, data: null }) }).flReno;
    eq(await failing.uploadPhoto({ name: 'big.mov' }, { id: P1, property_id: PROP }), { ok: false, status: 413, linked: false }, 'a refused upload is reported, not linked');
  }

  // ── 2. the tile ───────────────────────────────────────────────────────
  const bodyHtml = /<body>([\s\S]*)<\/body>/.exec(TILE)[1].replace(/<script[\s\S]*?<\/script>/g, '');
  const inline = [];
  { const re = /<script>([\s\S]*?)<\/script>/g; let m; while ((m = re.exec(TILE))) inline.push(m[1]); }
  const blockA = inline.find(s => s.indexOf('function sendEstimate') >= 0);
  const blockB = inline.find(s => s.indexOf('Renovation projects (live)') >= 0);
  ok(blockA && blockB && blockA !== blockB, 'the tile has the estimate block and the projects block');
  ok(blockB.indexOf('sendEstimate(') < 0, 'the projects block sends through sendProjectEstimate (the W1-14 test reads the first block)');

  // a world: routes answered by "METHOD path" -> {status, body} | function(body) -> {status, body}
  async function boot(opts) {
    opts = opts || {};
    const doc = createDocument(bodyHtml);
    const st = new FakeStorage();
    const calls = [];
    const ingestCalls = [];
    const win = {
      document: doc, localStorage: st, console, setTimeout, clearTimeout, URLSearchParams,
      location: { search: opts.search || '' },
      confirm: () => true,
      fetch: () => Promise.reject(new Error('offline')),
      FLIngest: { request: (s) => { ingestCalls.push(s); return Promise.resolve({ rows: [] }); }, stamp: () => '' },
      flApi: {
        authed: () => opts.signedIn !== false, authExpired: () => false,
        callX: async (m, p, b) => {
          calls.push({ m, p, b });
          const h = (opts.routes || {})[m + ' ' + p];
          if (!h) return { ok: false, status: 404, data: { detail: 'Not Found' } };
          const r = await (typeof h === 'function' ? h(b) : h);   // a handler may answer later (a promise)
          return { ok: r.status >= 200 && r.status < 300, status: r.status, data: r.body };
        }
      },
      flProperties: { list: async () => opts.props || [] },
      flEntities: { list: async () => [{ code: 'RIV_A', name: 'Rivergate Holdings' }] },
      flDocuments: { list: async () => ({ ok: true, status: 200, data: [] }) }
    };
    win.window = win; win.parent = win;
    const ctx = vm.createContext(win);
    vm.runInContext(RENO_SRC, ctx, { filename: 'fl-api-reno.js' });
    vm.runInContext(blockA, ctx, { filename: 'block-a.js' });
    vm.runInContext(blockB, ctx, { filename: 'block-b.js' });
    await settle();
    const $ = (id) => doc.getElementById(id);
    const click = async (el) => { el.click(); await settle(); };
    return { doc, st, win, calls, ingestCalls, $, click, text: (id) => $(id).textContent };
  }
  const visible = (el) => el && el.style.display !== 'none';

  const PROJECT = {
    id: P1, name: 'Kitchen <img src=x onerror=alert(1)> & \'bath\'', status: 'active', budget: 30000,
    property_id: PROP, entity_code: 'RIV_A', start_date: '2027-03-01', target_end_date: '2027-05-01',
    cost_tier: 'mid', notes: 'cabinets, tile', details: { lines: [
      { id: 'cab', label: 'Cabinets', est: 5000, actual_override: null },
      { id: 'tile', label: 'Tile', est: 2000, actual_override: 2500 }] }
  };
  const ROLLUP = {
    project_id: P1, budget: 30000, lines_est_total: 7000, jobs_est_total: 4800, estimate_total: 7000, estimate_basis: 'lines',
    actual_total: 6750.5, paid_total: 3000, unpaid_total: 1250.5, unlined_actual: null, variance: 249.5, amounts_visible: true,
    job_count: 1, bill_count: 2, bills_without_amount: 1, void_bill_count: 0,
    lines: [{ id: 'cab', label: 'Cabinets', est: 5000, actual: 4250.5, actual_source: 'bills', variance: 749.5, job_count: 1, bill_count: 2, bills_without_amount: 1 },
            { id: 'tile', label: 'Tile', est: 2000, actual: 2500, actual_source: 'override', variance: -500, job_count: 0, bill_count: 0, bills_without_amount: 0 }],
    jobs: [{ id: J1, summary: 'Cabinets', status: 'open', est_cost: 4800, line_id: 'cab', actual: 4250.5, bill_count: 2, bills_without_amount: 1 }],
    covers: 'the jobs and bills you can see on this project; void bills are left out'
  };
  const JOBS = [{ id: J1, status: 'open', est_cost: 4800, reno_project_id: P1, details: { summary: 'Cabinets', reno_line_id: 'cab' } }];
  function liveRoutes(extra) {
    return Object.assign({
      'GET /api/reno-projects': { status: 200, body: [PROJECT] },
      ['GET /api/reno-projects/' + P1 + '/rollup']: { status: 200, body: ROLLUP },
      ['GET /api/work-orders?reno_project_id=' + P1]: { status: 200, body: JOBS }
    }, extra || {});
  }

  section('2. signed out and no access');
  {
    const w = await boot({ signedIn: false });
    ok(visible(w.$('rp-auth')) && !visible(w.$('rp-live')), 'signed out: the sign-in box, no project screen');
    ok(/Sign in to the Command Center/.test(w.text('rp-auth')), 'and it says to sign in');
    eq(w.calls.length, 0, 'nothing was asked of the API');
    const n = await boot({ routes: { 'GET /api/reno-projects': { status: 403, body: { detail: 'No entity access granted' } } } });
    ok(/You don't have access to any companies yet\./.test(n.text('rp-auth')) && /Ask the owner of this account to give you access\./.test(n.text('rp-auth')),
      'a 403 shows the frozen no-access words: ' + n.text('rp-auth'));
    const e = await boot({ routes: { 'GET /api/reno-projects': { status: 503, body: { detail: 'x' } } } });
    ok(/database update that has not been applied yet/.test(e.text('rp-list-msg')), 'a 503 says the database update is missing');
    const empty = await boot({ routes: { 'GET /api/reno-projects': { status: 200, body: [] } } });
    ok(/No renovation projects yet/.test(empty.text('rp-list-msg')) && !visible(empty.$('rp-table')), 'an empty account says so, no table');
    ok(/none entered yet/.test(empty.text('rp-kpis')) && !/\$0/.test(empty.text('rp-kpis')), 'no estimates is not $0');
  }

  section('3. the list is escaped and opening a project fills the editor');
  {
    const w = await boot({ routes: liveRoutes(), props: [{ id: PROP, address: 'Rivergate unit 4' }] });
    ok(visible(w.$('rp-live')) && visible(w.$('rp-table')), 'the live screen shows');
    eq(w.$('rp-rows').querySelectorAll('img').length, 0, 'a project name cannot plant markup');
    ok(w.text('rp-rows').indexOf("Kitchen <img src=x onerror=alert(1)> & 'bath'") >= 0, 'it shows as text, exactly as typed');
    ok(/Rivergate unit 4/.test(w.text('rp-rows')) && /In progress/.test(w.text('rp-rows')) && /\$7,000/.test(w.text('rp-rows')), 'property, plain status and the line estimate show');
    await w.click(w.doc.querySelector('[data-act="open"]'));
    ok(visible(w.$('rp-editor')) && visible(w.$('rp-detail')), 'the editor and the detail open');
    eq([w.$('rp_name').value, w.$('rp_property').value, w.$('rp_entity').value, w.$('rp_status').value, w.$('rp_budget').value, w.$('rp_start').value],
      [PROJECT.name, PROP, 'RIV_A', 'active', '30000', '2027-03-01'], 'fields are filled through .value');
    const labels = Array.from(w.doc.querySelectorAll('#rp-lines input[data-line="label"]')).map(i => i.value);
    const acts = Array.from(w.doc.querySelectorAll('#rp-lines input[data-line="actual"]')).map(i => i.value);
    eq([labels, acts], [['Cabinets', 'Tile'], ['', '2500']], 'budget lines load with the hand-entered actual');
    ok(w.calls.some(c => c.p === '/api/reno-projects/' + P1 + '/rollup') && w.calls.some(c => c.p === '/api/work-orders?reno_project_id=' + P1),
      'the project asks for its roll-up and its jobs (?reno_project_id=)');
    const roll = w.text('rp-rollup');
    ok(/\$7,000/.test(roll) && /\$6,750\.5/.test(roll) && /\$249\.5 under/.test(roll) && /\$500 over/.test(roll), 'estimate, actual and difference show: ' + roll.slice(0, 200));
    ok(/1 bill has no amount yet/.test(roll), 'an incomplete actual says so');
    ok(/\(entered\)/.test(roll), 'a hand-entered actual is labelled');
    ok(/Cabinets/.test(w.text('rp-jobs')) && /\$4,250\.5/.test(w.text('rp-jobs')), 'the jobs list shows what was billed');
  }

  section('4. Seed line items and Send to Deal Analyzer use the real project');
  {
    const posted = [];
    const w = await boot({ routes: liveRoutes({ 'POST /api/work-orders': (b) => { posted.push(b); return { status: 201, body: Object.assign({ id: 'new-' + posted.length }, b) }; } }) });
    await w.click(w.doc.querySelector('[data-act="open"]'));
    await w.click(w.doc.querySelector('[data-act="seed"]'));
    eq(posted.map(b => b.details.reno_line_id), ['tile'], 'only the line with no job is seeded');
    eq(posted[0], { reno_project_id: P1, status: 'open', details: { summary: 'Tile', source: 'reno_seed', reno_line_id: 'tile' }, property_id: PROP, entity_code: 'RIV_A', est_cost: 2000 },
      'as a work order with est_cost on the project');
    ok(/1 job opened/.test(w.text('rj-msg')) && /no money moved/.test(w.text('rj-msg')), 'and it says what it did: ' + w.text('rj-msg'));
    await w.click(w.doc.querySelector('[data-act="send"]'));
    const ests = JSON.parse(w.st.getItem('fl_reno_estimate_v1')).estimates;
    eq(ests.length, 1, 'one estimate stored');
    eq([ests[0].id, ests[0].total, ests[0].basis, ests[0].reno_project_id, ests[0].label, ests[0].active], ['reno-' + P1, 7000, 'line items', P1, PROJECT.name, true],
      'the analyzer gets the project\'s own estimate and id, no typed figure');
    ok(!('sqft' in ests[0]) && !('scope' in ests[0]), 'the quick-budget boxes are not read for a project send');
    // add a job by hand
    w.$('rj_summary').value = 'Haul away old cabinets'; w.$('rj_cost').value = '0';
    await w.click(w.doc.querySelector('[data-act="add-job"]'));
    eq(posted[1], { reno_project_id: P1, status: 'open', property_id: PROP, entity_code: 'RIV_A', details: { summary: 'Haul away old cabinets', source: 'build-renovate' }, est_cost: 0 },
      'add job: a typed 0 is a real zero, tied to the project');
    w.$('rj_summary').value = '';
    await w.click(w.doc.querySelector('[data-act="add-job"]'));
    eq(posted.length, 2, 'a job with no description is not sent');
  }

  section('4b. Seed and Add job never open a job twice (C-1)');
  {
    // both lines already have a job
    const BOTH = [JOBS[0], { id: 'j-tile', status: 'open', reno_project_id: P1, details: { summary: 'Tile', reno_line_id: 'tile' } }];
    const jobsPath = 'GET /api/work-orders?reno_project_id=' + P1;
    const postTo = (posted) => (b) => { posted.push(b); return { status: 201, body: Object.assign({ id: 'new-' + posted.length }, b) }; };

    // (A) the jobs read failed: Seed re-reads, and opens nothing while the jobs cannot be read
    let p1 = [];
    const a = await boot({ routes: liveRoutes({ [jobsPath]: { status: 500, body: { detail: 'x' } }, 'POST /api/work-orders': postTo(p1) }) });
    await a.click(a.doc.querySelector('[data-act="open"]'));
    await a.click(a.doc.querySelector('[data-act="seed"]'));
    eq(p1.length, 0, 'jobs read failed: no job is opened');
    ok(/no job was opened/.test(a.text('rj-msg')) && /second job/.test(a.text('rj-msg')), 'and it says why: ' + a.text('rj-msg'));
    ok(!a.doc.querySelector('[data-act="seed"]').disabled, 'Seed can be tried again');

    // (A2) the screen's jobs read failed but the jobs are there by the time Seed is clicked
    let failFirst = true, p2 = [];
    const a2 = await boot({ routes: liveRoutes({ [jobsPath]: () => { if (failFirst) { failFirst = false; return { status: 500, body: {} }; } return { status: 200, body: BOTH }; },
      'POST /api/work-orders': postTo(p2) }) });
    await a2.click(a2.doc.querySelector('[data-act="open"]'));
    await a2.click(a2.doc.querySelector('[data-act="seed"]'));
    eq(p2.length, 0, 'a failed screen read is not taken as "no jobs": the fresh read finds both lines seeded');
    ok(/already has a job/.test(a2.text('rj-msg')), 'and it says every line already has a job: ' + a2.text('rj-msg'));

    // (B) Seed clicked while the screen's jobs read is still pending
    let release = null, p3 = [], n = 0;
    const b = await boot({ routes: liveRoutes({ [jobsPath]: () => { n++; if (n === 1) return new Promise(res => { release = () => res({ status: 200, body: BOTH }); }); return { status: 200, body: BOTH }; },
      'POST /api/work-orders': postTo(p3) }) });
    await b.click(b.doc.querySelector('[data-act="open"]'));
    await b.click(b.doc.querySelector('[data-act="seed"]'));
    eq(p3.length, 0, 'Seed before the jobs arrive opens nothing twice');
    if (release) release();
    await settle();

    // (C) a double-click on Seed runs once
    const p4 = [];
    const c = await boot({ routes: liveRoutes({ 'POST /api/work-orders': postTo(p4) }) });
    await c.click(c.doc.querySelector('[data-act="open"]'));
    const seedBtn = c.doc.querySelector('[data-act="seed"]');
    seedBtn.click(); seedBtn.click();
    await settle(20);
    eq(p4.map(x => x.details.reno_line_id), ['tile'], 'a double-click on Seed opens the job once');

    // (D) a double-click on Add job adds it once
    const p5 = [];
    const d = await boot({ routes: liveRoutes({ 'POST /api/work-orders': postTo(p5) }) });
    await d.click(d.doc.querySelector('[data-act="open"]'));
    d.$('rj_summary').value = 'Patch drywall';
    const addBtn = d.doc.querySelector('[data-act="add-job"]');
    addBtn.click(); addBtn.click();
    await settle(20);
    eq(p5.length, 1, 'a double-click on Add job adds one job');
    ok(!addBtn.disabled, 'and the button is usable again afterwards');
  }

  section('5. withheld actuals and a missing database update');
  {
    const hidden = Object.assign({}, ROLLUP, { amounts_visible: false, actual_total: null, paid_total: null, unpaid_total: null, variance: null,
      lines: ROLLUP.lines.map(l => Object.assign({}, l, { actual: null, variance: null })), jobs: ROLLUP.jobs.map(j => Object.assign({}, j, { actual: null })) });
    const w = await boot({ routes: liveRoutes({ ['GET /api/reno-projects/' + P1 + '/rollup']: { status: 200, body: hidden } }) });
    await w.click(w.doc.querySelector('[data-act="open"]'));
    const roll = w.text('rp-rollup');
    ok(/limited to people with access to financial figures/.test(roll) && /limited/.test(w.text('rp-jobs')), 'withheld actuals say so');
    ok(!/\$0\b/.test(roll), 'never as $0');
    ok(/\$7,000/.test(roll), 'the estimate still shows');
    ok(Array.from(w.doc.querySelectorAll('#rp-lines input[data-line="actual"]')).every(i => i.disabled), 'the hand-entered actual cannot be typed');
    const g = await boot({ routes: liveRoutes({ ['GET /api/reno-projects/' + P1 + '/rollup']: { status: 503, body: { detail: 'x' } } }) });
    await g.click(g.doc.querySelector('[data-act="open"]'));
    ok(/database update that has not been applied yet/.test(g.text('rp-rollup')), 'a 503 roll-up says the database update is missing');
  }

  section('5b. clearance comes from the project, not the roll-up (C-4, S-3)');
  {
    const UNCLEARED = Object.assign({}, PROJECT, { actuals_visible: false,
      details: { lines: PROJECT.details.lines.map(l => Object.assign({}, l, { actual_override: null })) } });
    const actualBoxes = (w) => Array.from(w.doc.querySelectorAll('#rp-lines input[data-line="actual"]'));
    // the roll-up never loads (503): the boxes are still closed for this person
    let pending = null;
    const patches = [];
    const w = await boot({ routes: liveRoutes({ 'GET /api/reno-projects': { status: 200, body: [UNCLEARED] },
      ['GET /api/reno-projects/' + P1 + '/rollup']: () => new Promise(res => { pending = res; }),
      ['PATCH /api/reno-projects/' + P1]: (b) => { patches.push(b); return { status: 200, body: Object.assign({}, UNCLEARED, b) }; } }) });
    await w.click(w.doc.querySelector('[data-act="open"]'));
    ok(actualBoxes(w).length === 2 && actualBoxes(w).every(i => i.disabled), 'while the roll-up is loading, the actual boxes are closed');
    await w.click(w.doc.querySelector('[data-act="save"]'));
    eq(patches.length, 1, 'saved once');
    ok(patches[0].details.lines.every(l => !('actual_override' in l)), 'no actual is sent by a person who cannot see them');
    pending({ status: 503, body: { detail: 'x' } });
    await settle();
    ok(actualBoxes(w).every(i => i.disabled), 'a failed roll-up does not open them either');
    // a new project reads the person's clearance off the listed one
    await w.click(w.doc.querySelector('[data-act="new"]'));
    ok(actualBoxes(w).every(i => i.disabled), 'a new project: closed too (clearance is the person\'s)');
    // a cleared person keeps them open even when the roll-up fails
    const cl = await boot({ routes: liveRoutes({ 'GET /api/reno-projects': { status: 200, body: [Object.assign({}, PROJECT, { actuals_visible: true })] },
      ['GET /api/reno-projects/' + P1 + '/rollup']: { status: 503, body: { detail: 'x' } } }) });
    await cl.click(cl.doc.querySelector('[data-act="open"]'));
    ok(actualBoxes(cl).every(i => !i.disabled) && actualBoxes(cl)[1].value === '2500', 'cleared: open, with the entered figure');
    // nothing known yet (no project listed): the API refuses an actual it will not keep, and the tile says so
    const refusal = 'Actual costs can only be entered or changed by someone with access to financial figures. Nothing was saved.';
    const e = await boot({ routes: { 'GET /api/reno-projects': { status: 200, body: [] },
      'POST /api/reno-projects': { status: 403, body: { detail: refusal } } } });
    await e.click(e.doc.querySelector('[data-act="new"]'));
    e.$('rp_name').value = 'Porch';
    e.doc.querySelector('#rp-lines input[data-line="label"]').value = 'Boards';
    e.doc.querySelector('#rp-lines input[data-line="actual"]').value = '900';
    await e.click(e.doc.querySelector('[data-act="save"]'));
    ok(e.text('rp-msg').indexOf(refusal) >= 0 && !/Saved\./.test(e.text('rp-msg')), 'the refusal is shown in plain words, never "Saved": ' + e.text('rp-msg'));
  }

  section('6. saving a new project and deep-linking one');
  {
    const sent = [];
    const w = await boot({ routes: liveRoutes({ 'POST /api/reno-projects': (b) => { sent.push(b); return { status: 201, body: Object.assign({ id: P2, status: 'planned' }, b) }; } }) });
    await w.click(w.doc.querySelector('[data-act="new"]'));
    ok(visible(w.$('rp-editor')) && !visible(w.$('rp-detail')), 'a new project opens the editor only');
    await w.click(w.doc.querySelector('[data-act="save"]'));
    ok(/A project name is required/.test(w.text('rp-msg')) && sent.length === 0, 'no name, nothing sent');
    w.$('rp_name').value = 'Roof'; w.$('rp_budget').value = '12,500';
    w.doc.querySelector('#rp-lines input[data-line="label"]').value = 'Shingles';
    w.doc.querySelector('#rp-lines input[data-line="est"]').value = '9000';
    await w.click(w.doc.querySelector('[data-act="add-line"]'));
    eq(w.doc.querySelectorAll('#rp-lines input[data-line="label"]').length, 2, 'a line is added');
    eq(w.doc.querySelector('#rp-lines input[data-line="label"]').value, 'Shingles', 'typed lines survive adding one');
    await w.click(w.doc.querySelector('[data-act="save"]'));
    eq(sent.length, 1, 'saved once');
    eq(sent[0], { name: 'Roof', status: 'planned', budget: 12500, details: { lines: [{ label: 'Shingles', est: 9000, actual_override: null }] } },
      'only what was typed is sent; the blank line is dropped');
    ok(/Saved/.test(w.text('rp-msg')) && visible(w.$('rp-detail')), 'saved, and the project detail opens');
    ok(/Roof/.test(w.text('rp-rows')), 'the list shows it');
    w.$('rp_budget').value = '-5';
    await w.click(w.doc.querySelector('[data-act="save"]'));
    ok(/budget must be an amount of 0 or more/.test(w.text('rp-msg')), 'a negative budget is refused before sending');

    const d = await boot({ routes: liveRoutes(), search: '?reno_project_id=' + P1 });
    ok(visible(d.$('rp-editor')) && d.$('rp_name').value === PROJECT.name, '?reno_project_id= opens that project');
  }

  section('7. switched off: design renders and material prices');
  {
    const w = await boot({ routes: liveRoutes() });
    eq(w.ingestCalls.length, 0, 'material prices: nothing is fetched while the switch is off');
    ok(/not connected yet/.test(w.text('materials')) && /NOT CONNECTED/.test(w.text('materials-state')), 'and the tile says not connected');
    ok(/NOT CONNECTED/.test(w.text('design-state')) && /switched off until a design provider is chosen/.test(w.text('design-note')), 'design renders say not connected');
    ok(/RENO_SWITCHES = \{ design_renders: false, material_feed: false \}/.test(TILE), 'both switches ship off');
    ok(!/<input[^>]*\bvalue="/.test(TILE), 'no input is pre-filled in the markup');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.log('  FAIL: threw ' + (e && e.stack || e)); process.exit(1); });
