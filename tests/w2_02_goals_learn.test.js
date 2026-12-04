'use strict';
/* W2-02 — Goals & Growth and Learn, run (not grepped). Plain node, no dependencies.
   Run:  node tests/w2_02_goals_learn.test.js   (exit code 1 on failure)

     1. Roadmap derivation (layers/learn-coach/artifact/roadmap.js): the step you are on comes from
        the account's deals, properties and leases; unknown is never shown as a step.
     2. Goals helpers (shared/fl-api-goals.js): escaping, the form -> payload
        rule (blank is null, never 0), plain error words, and the HTML builders.
     3. The Goals screen in a small DOM with a fake API: signed out shows nothing made up; signed in
        draws the server's goals and summary; Mark met / Delete send the right calls.
     4. The Learn screen in a small DOM: signed out marks no step; signed in marks the derived step;
        Strategy asks the agent when signed in and labels the general list as the fallback.
     5. The removed promises stay removed (sample figures, 'Ask Sage', alert() pop-ups, the lender
        scrape, 'Coach remembers').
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

const GOALS_HTML = 'layers/goals-growth/artifact/index.html';
const GOALS_JS = 'shared/fl-api-goals.js';   // moved out of the tile folder at the wave 2a integration
const LEARN_HTML = 'layers/learn-coach/artifact/index.html';
const ROADMAP_JS = 'layers/learn-coach/artifact/roadmap.js';

const Roadmap = require(path.join(ROOT, ROADMAP_JS));
const G = require(path.join(ROOT, GOALS_JS));

// The helper has one home: the page loads it from shared/, after the shared API helper, and no
// second copy is left beside the tile.
{
  const page = read(GOALS_HTML);
  const tag = page.search(/<script src="\.\.\/\.\.\/\.\.\/shared\/fl-api-goals\.js(\?v=[^"]*)?"><\/script>/);
  const api = page.search(/<script src="\.\.\/\.\.\/\.\.\/shared\/fl-api\.js(\?v=[^"]*)?"><\/script>/);
  ok(api >= 0 && tag > api, 'the goals page loads shared/fl-api-goals.js after shared/fl-api.js');
  ok(!/<script src="fl-api-goals\.js/.test(page), 'the goals page no longer asks for a copy beside the tile');
  ok(!fs.existsSync(path.join(ROOT, 'layers/goals-growth/artifact/fl-api-goals.js')), 'no second copy of the goals helper beside the tile');
}

// ── 1. roadmap derivation ──────────────────────────────────────────────────────────────────
section('1. roadmap derivation');
{
  const states = (r) => r.steps.map((s) => s.state).join(',');
  let r = Roadmap.derive(null);
  eq(r.known, false, 'nothing read -> not known');
  eq(states(r), 'open,open,open,open,open,open', 'nothing read -> no step marked');
  eq(r.current, null, 'nothing read -> no current step');

  r = Roadmap.derive({ deals: [], properties: [], leases: [] });
  eq(r.current, 1, 'an empty account starts at Find');
  eq(states(r), 'here,next,next,next,next,next', 'empty account states');
  ok(/Deal Finder/.test(r.basis), 'empty account points to Deal Finder');

  r = Roadmap.derive({ deals: [{ stage: 'finder' }], properties: [], leases: [] });
  eq(r.current, 1, 'a deal still at Find keeps you on Find');

  r = Roadmap.derive({ deals: [{ stage: 'analyzer' }, { stage: 'finder' }], properties: [], leases: [] });
  eq(r.current, 2, 'a deal at the Analyzer puts you on step 2');
  eq(states(r), 'done,here,next,next,next,next', 'analyzer states');

  r = Roadmap.derive({ deals: [{ stage: 'decider' }], properties: [], leases: [] });
  eq(r.current, 3, 'a deal at the Decider puts you on Fund');

  r = Roadmap.derive({ deals: [{ stage: 'won' }], properties: [], leases: [] });
  eq(r.current, 5, 'a won deal with no property record puts you on Fix');

  r = Roadmap.derive({ deals: [{ stage: 'dead' }, { stage: 'dead' }], properties: [], leases: [] });
  eq(r.current, 1, 'dead deals count for nothing');

  r = Roadmap.derive({ deals: [], properties: [{ status: 'rehab' }], leases: [] });
  eq(r.current, 5, 'a property in rehab: Fix is here');
  eq(states(r), 'done,done,done,done,here,next', 'rehab states');

  r = Roadmap.derive({ deals: [], properties: [{ status: 'vacant' }], leases: [] });
  eq(r.current, 6, 'a vacant (rent-ready) property: Lease is here');

  r = Roadmap.derive({ deals: [], properties: [{ status: 'rehab' }], leases: [{ status: 'active' }] });
  eq(r.complete, true, 'an active lease completes the loop');
  eq(r.current, null, 'complete -> no current step');

  r = Roadmap.derive({ deals: [], properties: [{ status: 'occupied' }], leases: null });
  eq(r.complete, true, 'an occupied property completes the loop even without leases');
  ok(/leases could not be read/.test(r.basis), 'missing leases are named in the basis');

  r = Roadmap.derive({ deals: null, properties: [{ status: 'listed' }], leases: [{ status: 'ended' }] });
  eq(r.current, 6, 'deals unreadable: still derived from properties; ended lease is not active');
  ok(/deals could not be read/.test(r.basis), 'unreadable deals are named');
  ok(/1 property/.test(r.basis) && /0 active leases/.test(r.basis), 'basis counts what it used');
}

// ── 2. goals helpers ───────────────────────────────────────────────────────────────────────
section('2. goals helpers');
{
  eq(G.esc(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;', 'esc escapes all five');
  eq(G.fmtValue('doors', null), '—', 'unknown figure is a dash, never 0');
  eq(G.fmtValue('doors', 12), '12 doors', 'doors');
  eq(G.fmtValue('ltv', 0.6), '60%', 'ltv ratio as percent');
  eq(G.fmtTarget('ltv', 50), '50%', 'ltv target typed as percent');
  eq(G.fmtTarget('ltv', 0.45), '45%', 'ltv target typed as ratio');
  eq(G.fmtValue('noi', 49000), '$49,000 this year', 'noi');
  eq(G.fmtValue('per_door', 287.88), '$288 per door a month', 'per door');

  let b = G.buildPayload({ title: '  Own 20 doors ', metric: 'doors', target: '20', target_date: '2027-06-30', entity_code: 'RIVERGATE_HOLD', notes: '' });
  eq(b, { ok: true, payload: { title: 'Own 20 doors', metric: 'doors', target_value: 20, target_date: '2027-06-30', entity_code: 'RIVERGATE_HOLD', notes: null } }, 'full payload');
  b = G.buildPayload({ title: 'Grow', metric: 'noi', target: '', target_date: '', entity_code: '' });
  eq(b.payload.target_value, null, 'blank target is null, not 0');
  eq(b.payload.entity_code, null, 'blank company is the whole portfolio');
  b = G.buildPayload({ title: 'Story', metric: '', target: '5' });
  eq([b.payload.metric, b.payload.target_value], [null, null], 'a narrative goal carries no number');
  eq(G.buildPayload({ title: ' ', metric: 'doors' }).ok, false, 'a blank name is refused');
  eq(G.buildPayload({ title: 'x', metric: 'vibes' }).ok, false, 'an unknown measure is refused');
  eq(G.buildPayload({ title: 'x', metric: 'doors', target: 'lots' }).ok, false, 'a non-number target is refused');
  eq(G.buildPayload({ title: 'x', metric: 'doors', target: '$1,250' }).payload.target_value, 1250, 'money punctuation is read');
  eq(G.buildPayload({ title: 'x', metric: 'doors', target_date: '6/30/27' }).ok, false, 'a loose date is refused');

  ok(/signed out/i.test(G.errorWords({ ok: false, status: 0 }, false)), 'status 0 signed out');
  ok(/reach/.test(G.errorWords({ ok: false, status: 0 }, true)), 'status 0 signed in = unreachable');
  eq(G.errorWords({ ok: false, status: 403, data: { detail: 'only the goal\'s creator' } }, true), 'Not allowed: only the goal\'s creator.', '403 uses the server words');
  ok(/database update/.test(G.errorWords({ ok: false, status: 503, data: { error: 'database_update_needed' } }, true)), '503 database update');
  ok(/title/.test(G.errorWords({ ok: false, status: 422, data: { detail: [{ msg: 'title too short' }] } }, true)), '422 lists validation messages');

  const evil = '<img src=x onerror="alert(1)">\'';
  const html = G.goalHtml({ id: 'a"b', title: evil, metric: 'doors', target_value: 20, entity_code: 'RG', status: 'active', target_date: '2027-06-30' },
    { status: 'GREEN', pct: 0.6, current: 12, reason: 'On pace.' }, { RG: 'Rivergate <Holdings>' });
  ok(html.indexOf('<img') < 0 && html.indexOf('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;') >= 0, 'goal title escaped');
  ok(html.indexOf('data-id="a&quot;b"') >= 0, 'goal id escaped in the attribute');
  ok(html.indexOf('Rivergate &lt;Holdings&gt;') >= 0, 'company name escaped');
  ok(/width:60%/.test(html), 'bar width from the server percentage');
  ok(/12 doors of 20 doors/.test(html), 'current of target');
  const over = G.goalHtml({ id: '1', title: 't', metric: 'doors', target_value: 5, status: 'active' }, { status: 'GREEN', pct: 3.2, current: 16 }, {});
  ok(/width:100%/.test(over), 'bar is capped at 100%');
  const hidden = G.goalHtml({ id: '1', title: 't', metric: 'noi', target_value: 5, status: 'active' }, { status: 'HIDDEN', hidden: true, pct: null, current: null, reason: 'Money figures need the owner\'s financial clearance.' }, {});
  ok(/Progress hidden/.test(hidden) && !/width:/.test(hidden), 'hidden goal shows no bar and says why');
  const noProg = G.goalHtml({ id: '1', title: 't', metric: 'doors', target_value: 5, status: 'active' }, undefined, {});
  ok(/could not be read/.test(noProg), 'no progress item says so');
  const met = G.goalHtml({ id: '1', title: 't', metric: 'doors', status: 'met' }, { status: 'GREEN', pct: 1 }, {});
  ok(/data-act="reopen"/.test(met) && !/data-act="met"/.test(met), 'a met goal offers Reopen');

  const sum = G.summaryHtml({ equity: { status: 'MEASURED', value: 360000 }, monthly_cash_flow: { status: 'UNKNOWN', value: null, reason: 'No categorised income' },
    next_deal: { status: 'RED', ready: false, months_to_ready: 13, reason: 'Not ready: $25,000 short' } });
  ok(/\$360,000/.test(sum), 'equity figure');
  ok(/No categorised income/.test(sum) && /CASH FLOW<\/div><div class="rv">—/.test(sum), 'unknown cash flow is a dash with the reason');
  ok(/~13 mo/.test(sum) && /data-open="deal-finder"/.test(sum), 'next deal months and link');
  const hid = G.summaryHtml({ equity: { status: 'HIDDEN' }, monthly_cash_flow: { status: 'HIDDEN' }, next_deal: { status: 'HIDDEN' } });
  eq((hid.match(/Hidden: needs financial clearance/g) || []).length, 3, 'all three hidden');
  // fix round 1, C-3: a red capital rule never gets a "~N mo" headline, even if months came back
  const redRule = G.summaryHtml({ next_deal: { status: 'RED', ready: false, months_to_ready: 5, rules_red: ['Loan-to-value'], reason: 'Not ready: capital rule(s) red: Loan-to-value' } });
  ok(!/~5 mo/.test(redRule) && /NEXT DEAL<\/div><div class="rv">Not yet/.test(redRule), 'a red rule reads Not yet, not ~N mo');

  // fix round 1, C-1/S-1: an edit sends only what changed; the goal's own company stays an option
  const stored = { id: 'g', title: 'Own 20 doors', metric: 'doors', target_value: 20, target_date: '2027-06-30', entity_code: 'RIVERGATE_HOLD', notes: null, status: 'active' };
  const same = G.buildPayload({ title: 'Own 20 doors', metric: 'doors', target: '20', target_date: '2027-06-30', entity_code: 'RIVERGATE_HOLD', notes: '' }).payload;
  eq(G.editPatch(stored, same), {}, 'an unchanged form sends nothing');
  eq(G.editPatch(stored, Object.assign({}, same, { title: 'Own 24 doors' })), { title: 'Own 24 doors' }, 'a title change sends only the title');
  eq(G.editPatch(stored, Object.assign({}, same, { entity_code: null })), { entity_code: null }, 'choosing Whole portfolio on purpose is sent');
  eq(G.editPatch(Object.assign({}, stored, { target_date: '2027-06-30T00:00:00' }), same), {}, 'a stored date with a time part is the same date');
  eq(G.editPatch(stored, Object.assign({}, same, { target_value: null })), { target_value: null }, 'clearing the target is sent');
  let opts = G.entityOptionsHtml([{ code: 'RIVERGATE_WEST', name: 'Rivergate West', active: true }, { code: 'RIVERGATE_OLD', name: 'Old', active: false }], 'RIVERGATE_HOLD');
  ok(/<option value="RIVERGATE_HOLD" selected>RIVERGATE_HOLD \(no longer listed\)<\/option>/.test(opts), 'a company missing from the list is kept, selected, and labelled');
  ok(!/RIVERGATE_OLD/.test(opts), 'an inactive company is still not offered');
  opts = G.entityOptionsHtml([{ code: 'RIVERGATE_HOLD', name: 'Rivergate <Holdings>', active: true }], 'RIVERGATE_HOLD');
  ok(/<option value="RIVERGATE_HOLD" selected>Rivergate &lt;Holdings&gt;<\/option>/.test(opts) && !/no longer listed/.test(opts), 'a listed company is selected by name, escaped');
  ok(/<option value="x&quot;y" selected>x&quot;y \(no longer listed\)/.test(G.entityOptionsHtml(null, 'x"y')), 'a kept code is escaped; a failed list still keeps it');
}

// ── a page in a small DOM ──────────────────────────────────────────────────────────────────
function bodyOf(rel) {
  const html = read(rel);
  const body = /<body>([\s\S]*)<\/body>/.exec(html)[1];
  return body.replace(/<script[\s\S]*?<\/script>/g, '');
}
function inlineScripts(rel) {
  const out = [], re = /<script>([\s\S]*?)<\/script>/g;
  let m; const html = read(rel);
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
}
function makePage(rel, opts) {
  const doc = createDocument(bodyOf(rel));
  const target = new EventTarget();
  const calls = [];
  const win = {
    document: doc, console, Event, URL, setTimeout, clearTimeout,
    addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
    parent: null, posted: [], confirmAnswer: true,
    confirm() { return win.confirmAnswer; },
  };
  win.window = win; win.self = win; win.parent = { postMessage(m) { win.posted.push(m); } };
  doc._window = target;
  win.flApi = {
    authed: () => !!opts.signedIn,
    callX(method, p, body) { calls.push({ method, path: p, body }); return Promise.resolve(opts.api(method, p, body)); },
  };
  win.flEntities = { listX: () => win.flApi.callX('GET', '/api/entities') };
  if (opts.agent) win.flAgent = { chat(msg, ctx, o) { calls.push({ agent: true, msg, ctx, o }); return Promise.resolve(opts.agent(msg)); } };
  win.FLSettings = { mount() {} };
  const ctx = vm.createContext(win);
  (opts.files || []).forEach((f) => vm.runInContext(read(f), ctx, { filename: f }));
  inlineScripts(rel).forEach((s, i) => vm.runInContext(s, ctx, { filename: rel + '#' + i }));
  return { doc, win, calls };
}

// ── 3. the Goals screen ────────────────────────────────────────────────────────────────────
async function goalsScreen() {
  section('3. the Goals screen');
  // signed out
  let p = makePage(GOALS_HTML, { signedIn: false, files: [GOALS_JS], api: () => ({ ok: false, status: 0, data: null }) });
  await settle();
  const state = p.doc.getElementById('gl-state');
  ok(/Sign in to see and set your goals/.test(state.textContent), 'signed out says so');
  eq(p.calls.length, 0, 'signed out makes no API call');
  eq(p.doc.getElementById('gl-summary').innerHTML, '', 'signed out shows no figures');

  // signed in
  const GID = '9b2f0000-0000-4000-8000-000000000001';
  const goalsData = [
    { id: GID, title: 'Own <b>20</b> doors', metric: 'doors', target_value: 20, target_date: '2027-06-30', entity_code: 'RIVERGATE_HOLD', status: 'active' },
    { id: 'g2', title: 'Old goal', metric: 'custom', target_value: null, target_date: null, entity_code: null, status: 'met' },
  ];
  const progressData = {
    as_of: '2026-11-27', money_visible: true,
    summary: { equity: { status: 'MEASURED', value: 360000 }, monthly_cash_flow: { status: 'MEASURED', value: 3000 },
      next_deal: { status: 'GREEN', ready: true, reason: 'Ready to go shopping.' } },
    goals: [{ goal_id: GID, status: 'GREEN', pct: 0.6, current: 12, reason: 'On pace.' }, { goal_id: 'g2', status: 'UNKNOWN', pct: null, current: null, reason: 'Mark it met.' }],
  };
  const api = (method, pth) => {
    if (method === 'GET' && pth === '/api/goals') return { ok: true, status: 200, data: goalsData };
    if (method === 'GET' && pth === '/api/goals/progress') return { ok: true, status: 200, data: progressData };
    if (method === 'GET' && pth === '/api/entities') return { ok: true, status: 200, data: [{ code: 'RIVERGATE_HOLD', name: 'Rivergate Holdings', active: true }] };
    if (method === 'PATCH') return { ok: true, status: 200, data: {} };
    if (method === 'DELETE') return { ok: true, status: 204, data: {} };
    if (method === 'POST') return { ok: false, status: 403, data: { detail: 'creating records requires edit access (view is read-only)' } };
    return { ok: false, status: 404, data: null };
  };
  p = makePage(GOALS_HTML, { signedIn: true, files: [GOALS_JS], api });
  await settle();
  const goalsEl = p.doc.getElementById('gl-goals');
  ok(goalsEl.innerHTML.indexOf('&lt;b&gt;20&lt;/b&gt;') >= 0, 'server title drawn escaped');
  ok(/Rivergate Holdings/.test(goalsEl.textContent), 'company name from the entities list');
  ok(/12 doors of 20 doors/.test(goalsEl.textContent), 'progress drawn from the server');
  ok(/\$360,000/.test(p.doc.getElementById('gl-summary').textContent), 'equity from the server');
  ok(/\$3,000\/mo/.test(p.doc.getElementById('gl-summary').textContent), 'cash flow from the server');
  ok(/Old goal/.test(p.doc.getElementById('gl-closed').textContent), 'met goal listed under met or set aside');
  ok(/Own <b>20<\/b> doors/.test(p.doc.getElementById('gl-miles').textContent), 'dated goal listed on the calendar card');
  ok(/week ending/.test(p.doc.getElementById('gl-asof').textContent), 'as-of line');

  p.doc.querySelector('[data-act="met"][data-id="' + GID + '"]').click();
  await settle();
  const patch = p.calls.find((c) => c.method === 'PATCH');
  eq(patch && [patch.path, patch.body], ['/api/goals/' + GID, { status: 'met' }], 'Mark met sends status met');

  p.win.confirmAnswer = false;
  p.doc.querySelector('[data-act="delete"][data-id="' + GID + '"]').click();
  await settle();
  ok(!p.calls.some((c) => c.method === 'DELETE'), 'declined confirm deletes nothing');
  p.win.confirmAnswer = true;
  p.doc.querySelector('[data-act="delete"][data-id="' + GID + '"]').click();
  await settle();
  ok(p.calls.some((c) => c.method === 'DELETE' && c.path === '/api/goals/' + GID), 'confirmed delete sends DELETE');

  // add a goal: the server refuses; the screen shows its words
  p.doc.getElementById('gl-add').click();
  ok(p.doc.getElementById('gl-form-card').style.display === '', 'add opens the form');
  p.doc.getElementById('gl-title').value = 'Grow';
  p.doc.getElementById('gl-metric').value = 'doors';
  p.doc.getElementById('gl-target').value = '30';
  p.doc.getElementById('gl-save').click();
  await settle();
  const post = p.calls.find((c) => c.method === 'POST');
  eq(post && post.body, { title: 'Grow', metric: 'doors', target_value: 30, target_date: null, entity_code: null, notes: null }, 'create payload');
  ok(/Not allowed: creating records requires edit access/.test(p.doc.getElementById('gl-form-msg').textContent), 'refusal shown in plain words');

  // fix round 1, C-1/S-1: the company list fails to load; Edit on a company goal, change only the
  // title, Save -> the PATCH carries the title alone, never entity_code null
  const apiNoEnts = (m, pth, b) => (pth === '/api/entities' ? { ok: false, status: 503, data: null } : api(m, pth, b));
  p = makePage(GOALS_HTML, { signedIn: true, files: [GOALS_JS], api: apiNoEnts });
  await settle();
  p.doc.querySelector('[data-act="edit"][data-id="' + GID + '"]').click();
  ok(/RIVERGATE_HOLD \(no longer listed\)/.test(p.doc.getElementById('gl-entity').innerHTML), 'edit keeps the goal\'s company as an option');
  eq(p.doc.getElementById('gl-entity').value, 'RIVERGATE_HOLD', 'edit shows the goal\'s own company');
  p.doc.getElementById('gl-save').click();
  await settle();
  ok(!p.calls.some((c) => c.method === 'PATCH'), 'saving an unchanged edit sends nothing');
  p.doc.querySelector('[data-act="edit"][data-id="' + GID + '"]').click();
  p.doc.getElementById('gl-title').value = 'Own 24 doors';
  p.doc.getElementById('gl-save').click();
  await settle();
  const editPatch = p.calls.find((c) => c.method === 'PATCH');
  eq(editPatch && [editPatch.path, editPatch.body], ['/api/goals/' + GID, { title: 'Own 24 doors' }], 'a title-only edit sends only the title');
  p.doc.getElementById('gl-add').click();
  ok(!/no longer listed/.test(p.doc.getElementById('gl-entity').innerHTML), 'a new goal does not carry the edited goal\'s kept option');

  // progress unreachable: goals still listed, no figures invented
  const api2 = (m, pth) => (pth === '/api/goals/progress' ? { ok: false, status: 503, data: { error: 'database_update_needed' } } : api(m, pth));
  p = makePage(GOALS_HTML, { signedIn: true, files: [GOALS_JS], api: api2 });
  await settle();
  ok(/database update/.test(p.doc.getElementById('gl-state').textContent), 'progress failure explained');
  eq(p.doc.getElementById('gl-summary').innerHTML, '', 'no summary figures without progress');
  ok(/could not be read/.test(p.doc.getElementById('gl-goals').textContent), 'goal rows say progress could not be read');

  // the list itself refused
  p = makePage(GOALS_HTML, { signedIn: true, files: [GOALS_JS], api: () => ({ ok: false, status: 0, data: null }) });
  await settle();
  ok(/reach Foundation Layer/.test(p.doc.getElementById('gl-state').textContent), 'unreachable API explained');
}

// ── 4. the Learn screen ────────────────────────────────────────────────────────────────────
async function learnScreen() {
  section('4. the Learn screen');
  let p = makePage(LEARN_HTML, { signedIn: false, files: [ROADMAP_JS], api: () => ({ ok: false, status: 0, data: null }) });
  await settle();
  const head = () => p.doc.getElementById('rm-head').textContent;
  ok(!/you are on step/.test(head()), 'signed out marks no step');
  ok(p.doc.getElementById('rm-body').innerHTML.indexOf('you are here') < 0, 'signed out has no you-are-here tag');
  ok(/Sign in/.test(p.doc.getElementById('rm-basis').textContent), 'signed out says why');
  eq(p.calls.length, 0, 'signed out reads nothing');
  p.doc.getElementById('sg-text').value = 'I have about $25k';
  await p.win.__lcTalk();
  ok(/Signed-out fallback/.test(p.doc.getElementById('sg-out').textContent), 'signed-out strategy list is labelled the fallback');
  ok(!/scrape/i.test(p.doc.getElementById('sg-out').textContent), 'no lender-scrape promise in the fallback');

  // glossary opens inline, no pop-up
  const btn = p.doc.querySelector('[data-term="dscr"]');
  btn.click();
  eq(p.doc.getElementById('term-dscr').style.display, 'block', 'DSCR opens inline');
  eq(btn.getAttribute('aria-expanded'), 'true', 'the button says it is open');
  btn.click();
  eq(p.doc.getElementById('term-dscr').style.display, 'none', 'DSCR closes again');

  const api = (m, pth) => {
    if (pth === '/api/deals') return { ok: true, status: 200, data: [{ stage: 'analyzer' }, { stage: 'dead' }] };
    if (pth === '/api/properties') return { ok: true, status: 200, data: [] };
    if (pth === '/api/leases') return { ok: false, status: 403, data: { detail: 'no' } };
    return { ok: false, status: 404, data: null };
  };
  let answer = 'Consider a <script>x</script> DSCR loan.\nThen a partner.';
  p = makePage(LEARN_HTML, { signedIn: true, files: [ROADMAP_JS], api, agent: () => (answer ? { answer } : null) });
  await settle();
  ok(/you are on step 2/.test(p.doc.getElementById('rm-head').textContent), 'signed in marks step 2 from the deals');
  ok(/leases could not be read/.test(p.doc.getElementById('rm-basis').textContent), 'refused leases named');
  eq(p.calls.filter((c) => c.method === 'GET').map((c) => c.path).sort(), ['/api/deals', '/api/leases', '/api/properties'], 'reads deals, properties and leases');

  p.doc.querySelector('[data-sit="limited-cash"]').click();
  await p.win.__lcTalk();
  const ask = p.calls.find((c) => c.agent);
  ok(ask && ask.o.scope === 'learn-coach' && ask.ctx.scope === 'learn-coach', 'strategy asks the agent in the learn-coach scope');
  ok(ask && /limited amount of starting cash/.test(ask.msg), 'the situation goes in the question');
  const out = p.doc.getElementById('sg-out');
  ok(out.innerHTML.indexOf('<script>') < 0 && out.innerHTML.indexOf('&lt;script&gt;') >= 0, 'agent answer escaped');
  ok(/DSCR loan/.test(out.textContent) && !/fallback/.test(out.textContent), 'agent answer shown, not the fallback');

  answer = '';
  await p.win.__lcTalk();
  ok(/could not answer just now/.test(p.doc.getElementById('sg-out').textContent), 'no answer -> labelled fallback list');
}

// ── 5. removed promises stay removed ───────────────────────────────────────────────────────
function removed() {
  section('5. removed promises stay removed');
  const g = read(GOALS_HTML), l = read(LEARN_HTML);
  ['STUB_GOALS', 'Ask Sage', '$612K', '$410K', '$4,010', '~2 mo', 'Q1 2027', 'sample data', 'Sample data', 'onclick='].forEach((s) =>
    ok(g.indexOf(s) < 0, 'goals page no longer carries ' + JSON.stringify(s)));
  ['alert(', 'remembers', 'scrape', 'Sample state', 'Sample content', 'onclick=', 'ECH '].forEach((s) =>
    ok(l.indexOf(s) < 0, 'learn page no longer carries ' + JSON.stringify(s)));
}

(async () => {
  try {
    await goalsScreen();
    await learnScreen();
    removed();
  } catch (e) { failed++; console.log('  FAIL: threw ' + (e && e.stack || e)); }
  console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
