'use strict';
/* W2-14 — the Punch List runs on /api/punch-tasks. Plain node, no dependencies, nothing reaches a network.
   Run:  node tests/w2_14_punch.test.js   (exit code 1 on failure)

   The REAL shared/fl-api.js and shared/fl-api-punch.js run in a fake window with a fake fetch; the page's own script
   runs against tests/mini_dom.js. Made-up data only (the fictitious "Rivergate" set).

     1. flPunchTasks: the five calls go to the right method and path; filters are encoded; plain words per refusal;
        group() puts overdue first, then by due date, and the most recently finished first.
     2. The page, signed out: the sign-in card, no request.
     3. The page, signed in: open and done groups with counts, every value escaped, names from the roster, Edit and
        Delete only on tasks the viewer added; empty state; a 403 shows the frozen no-access words; a missing
        database update says so.
     4. Add, mark done, edit (only changed fields go up), delete (after a yes) — and a refusal is plain words.
     5. Filters: overdue only, assigned to me, area.
     6. The page itself: no internal TARS punch items or tech-debt register left, FLSettings mounted for
        'punch-list', fl-api-punch.js loads after fl-api.js, one ?v= token, no inline handlers. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const API_SRC = read('shared/fl-api.js');
const PUNCH_SRC = read('shared/fl-api-punch.js');
const PAGE = read('layers/punch-list/artifact/index.html');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }

const BASE = 'https://api.rivergate.test';
const ME = '22222222-2222-2222-2222-222222222222';
const MATE = '33333333-3333-3333-3333-333333333333';
const PROP = '99999999-0000-0000-0000-000000000001';

function pad(n) { return (n < 10 ? '0' : '') + n; }
function dayOffset(days) { const d = new Date(); d.setDate(d.getDate() + days); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

// A window with the real API files and a fake fetch answering "METHOD /path?query" or "/path?query".
function makeWorld(routes, opts) {
  opts = opts || {};
  const store = new Map(opts.signedOut ? [] : [['fl_auth_token', 'tok-1']]);
  const calls = [];
  const win = {
    console, setTimeout, clearTimeout, setInterval, clearInterval, URL, Promise, Date, JSON, Math, Array, Object, String,
    FL_API_BASE: BASE,
    localStorage: {
      get length() { return store.size; }, key: i => Array.from(store.keys())[i] || null,
      getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k),
    },
    FormData: function () {},
    fetch: async (url, init) => {
      const u = new URL(url);
      const method = (init && init.method) || 'GET';
      const p = u.pathname + u.search;
      calls.push({ method, path: p, body: init && init.body ? JSON.parse(init.body) : undefined });
      const h = routes[method + ' ' + p] || routes[p];
      if (!h) return { ok: false, status: 404, json: async () => ({ detail: 'Not Found' }) };
      const r = typeof h === 'function' ? h(init && init.body ? JSON.parse(init.body) : undefined) : h;
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
    },
  };
  win.window = win;
  win.flAuth = { token: () => store.get('fl_auth_token'), needsRefresh: () => false, expired: () => false };
  const ctx = vm.createContext(win);
  vm.runInContext(API_SRC, ctx, { filename: 'fl-api.js' });
  vm.runInContext(PUNCH_SRC, ctx, { filename: 'fl-api-punch.js' });
  return { win, ctx, calls, store };
}

// the page: its body markup into a mini_dom document, then its inline script (the one that starts the list)
function pageScript() {
  const re = /<script>([\s\S]*?)<\/script>/g; let m;
  while ((m = re.exec(PAGE))) { if (m[1].indexOf('function start()') >= 0) return m[1]; }
  throw new Error('no page script');
}
function bodyMarkup() {
  const b = PAGE.slice(PAGE.indexOf('<body>') + 6);
  return b.slice(0, b.indexOf('<script'));
}
async function openPage(routes, opts) {
  opts = opts || {};
  const w = makeWorld(routes, opts);
  const doc = createDocument(bodyMarkup());
  w.win.document = doc;
  w.win.parent = w.win;
  w.win.confirms = [];
  w.win.confirm = msg => { w.win.confirms.push(msg); return opts.confirm !== false; };
  vm.runInContext(pageScript(), w.ctx, { filename: 'punch-list.html' });
  await settle();
  return Object.assign(w, { doc, $: id => doc.getElementById(id) });
}

function task(over) {
  return Object.assign({
    id: 't-' + Math.random().toString(36).slice(2, 8), title: 'Replace porch light', status: 'open', priority: null,
    due_date: null, details: null, notes: null, entity_code: null, property_id: null, assignee_user_id: null,
    track: null, completed_at: null, created_by: ME, created_at: null, updated_at: null,
  }, over || {});
}

function baseRoutes(tasks, extra) {
  return Object.assign({
    'GET /api/punch-tasks': { status: 200, body: tasks },
    '/api/me': { status: 200, body: { user_id: ME, role: 'owner' } },
    '/api/team': { status: 200, body: [{ id: ME, email: 'owner@rivergate.test', active: true }, { id: MATE, email: 'sam@rivergate.test', full_name: 'Sam Rivers', active: true }] },
    '/api/entities': { status: 200, body: [{ code: 'RIVERGATE_A', name: 'Rivergate A LLC' }] },
    '/api/properties': { status: 200, body: [{ id: PROP, address: '12 Rivergate Ln' }] },
  }, extra || {});
}

async function main() {
  section('1. flPunchTasks: calls, filters, plain words, grouping');
  {
    const w = makeWorld({});
    const P = w.win.flPunchTasks;
    await P.list({ status: 'open', priority: 'high', track: 'build', assignee: 'me', property_id: PROP, overdue: true });
    await P.list();
    await P.get('a/b');
    await P.create({ title: 'x' });
    await P.update('t1', { status: 'done' });
    await P.del('t1');
    eq(w.calls.map(c => c.method + ' ' + c.path), [
      'GET /api/punch-tasks?property_id=' + PROP + '&status=open&priority=high&track=build&assignee=me&overdue=true',
      'GET /api/punch-tasks',
      'GET /api/punch-tasks/a%2Fb',
      'POST /api/punch-tasks',
      'PATCH /api/punch-tasks/t1',
      'DELETE /api/punch-tasks/t1',
    ], 'methods, paths and encoded filters');
    eq(w.calls[3].body, { title: 'x' }, 'the create body goes up as sent');
    eq(w.calls[4].body, { status: 'done' }, 'the patch body goes up as sent');
    eq(P.query({ overdue: false, status: '' }), '', 'empty and false filters are left out');

    eq(P.message({ status: 403 }, 'add'), "You can see this company's tasks but not add to them. Ask the account owner for edit access.", '403 add');
    eq(P.message({ status: 403 }, 'delete'), 'Only the person who added this task can delete it.', '403 delete');
    ok(/mark it done/.test(P.message({ status: 403 }, 'save')), '403 save says the assignee can still mark it done');
    ok(/gone/.test(P.message({ status: 404 }, 'save')), '404 on a task says it is gone');
    eq(P.message({ status: 422, data: { detail: "that person is not on this account's team, so the task cannot be assigned to them" } }, 'add'),
      "That person is not on this account's team, so the task cannot be assigned to them.", '422 reads the server sentence');
    eq(P.message({ status: 422, data: { detail: [{ msg: 'Value error, title cannot be blank' }] } }, 'add'), 'Title cannot be blank.', '422 validation list');
    ok(/database update/.test(P.message({ status: 503, data: { error: 'database_update_needed' } }, 'load')), '503 database update');
    ok(/server/.test(P.message({ status: 500, data: null }, 'load')), '500 is a server problem');
    ok(/connection/.test(P.message({ status: 0 }, 'load')), 'status 0 signed in = no connection');
    w.store.delete('fl_auth_token');
    ok(/signed out/.test(P.message({ status: 0 }, 'load')), 'status 0 signed out = signed out');
    eq(P.message({ status: 401 }, 'save'), 'Your session ended. Sign in again, then try once more.', '401');

    const today = '2026-12-03';
    const g = P.group([
      { id: 'later', status: 'open', due_date: '2027-01-01' },
      { id: 'none', status: 'open', due_date: null, priority: 'high' },
      { id: 'late', status: 'open', due_date: '2026-11-01' },
      { id: 'soon', status: 'open', due_date: '2026-12-10' },
      { id: 'd-old', status: 'done', completed_at: '2026-11-01T10:00:00Z', due_date: '2026-10-01' },
      { id: 'd-new', status: 'done', completed_at: '2026-12-01T10:00:00Z' },
    ], today);
    eq(g.open.map(t => t.id), ['late', 'soon', 'later', 'none'], 'open: overdue first, then by due date, no date last');
    eq(g.done.map(t => t.id), ['d-new', 'd-old'], 'done: most recently finished first');
    ok(!P.isOverdue({ status: 'done', due_date: '2026-01-01' }, today), 'a done task is never overdue');
    eq(P.TRACKS.map(t => t[0]), ['admin', 'it', 'build', 'legal', 'financial', 'portfolio', 'market'], 'areas match the API list');
  }

  section('2. signed out: the sign-in card and no request');
  {
    const w = await openPage(baseRoutes([]), { signedOut: true });
    ok(/SIGN IN REQUIRED/.test(w.$('pl-auth').innerHTML), 'sign-in card');
    eq(w.$('pl-live').style.display, 'none', 'the list stays hidden');
    eq(w.calls.length, 0, 'nothing was sent');
  }

  section('3. signed in: grouped list, escaped, names, buttons, empty state, refusals');
  {
    const evil = '<img src=x onerror="alert(1)"> & \'quote\'';
    const tasks = [
      task({ id: 'a', title: evil, notes: '<b>n</b>', priority: 'high', due_date: dayOffset(-3), assignee_user_id: MATE, property_id: PROP, track: 'build' }),
      task({ id: 'b', title: 'Mow the back lot', due_date: dayOffset(5), created_by: MATE, assignee_user_id: ME }),
      task({ id: 'c', title: 'Old job', status: 'done', completed_at: '2026-11-30T10:00:00Z' }),
    ];
    const w = await openPage(baseRoutes(tasks));
    const open = w.$('pl-open').innerHTML, done = w.$('pl-done').innerHTML;
    eq(w.$('pl-open-count').textContent, '2', 'two open');
    eq(w.$('pl-done-count').textContent, '1', 'one done');
    ok(w.$('pl-open').querySelector('img') === null, 'a hostile title makes no element');
    eq(w.doc.querySelector('[data-id="a"]').closest('.pl-item').querySelector('.pl-title').textContent, evil, 'it reads back as the text it is');
    const esc = vm.runInContext('esc', w.ctx);
    eq(esc('<a href="x">&\'</a>'),'&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;', 'the page escaper covers all five characters');
    ok(open.indexOf('&lt;b&gt;n&lt;/b&gt;') >= 0, 'notes are escaped');
    ok(open.indexOf('Overdue') >= 0 && open.indexOf('Overdue') < open.indexOf('Mow the back lot'), 'the overdue task is first and says so');
    ok(open.indexOf('For: Sam Rivers') >= 0, 'the assignee is named from the roster');
    ok(open.indexOf('For: You') >= 0, 'a task for the viewer says You');
    ok(open.indexOf('12 Rivergate Ln') >= 0, 'the property is named');
    ok(open.indexOf('Build, Renovate &amp; Maintenance') >= 0, 'the area label');
    const rowB = w.doc.querySelector('[data-act="toggle"][data-id="b"]').closest('.pl-item').innerHTML;
    ok(rowB.indexOf('data-act="edit"') < 0 && rowB.indexOf('data-act="del"') < 0, 'no Edit/Delete on a task someone else added');
    ok(w.doc.querySelector('[data-act="edit"][data-id="a"]'), 'Edit on the viewer\'s own task');
    ok(done.indexOf('Old job') >= 0 && done.indexOf('Done ') >= 0, 'the done group shows when it was finished');
    const entityOpts = w.$('t_entity').innerHTML;
    ok(entityOpts.indexOf('Rivergate A LLC (RIVERGATE_A)') >= 0, 'companies fill the picker');
    ok(w.$('t_assignee').innerHTML.indexOf('Sam Rivers') >= 0 && w.$('t_assignee').innerHTML.indexOf('>Me<') >= 0, 'people fill the assignee picker');

    const e = await openPage(baseRoutes([]));
    ok(/No tasks yet/.test(e.$('pl-open').innerHTML), 'empty state is honest');
    eq(e.$('pl-open-count').textContent, '0', 'zero open');

    const f = await openPage(baseRoutes([], { 'GET /api/punch-tasks': { status: 403, body: { detail: 'No entity access granted' } } }));
    ok(f.$('pl-open').innerHTML.indexOf("You don't have access to any companies yet.") >= 0 &&
       f.$('pl-open').innerHTML.indexOf('Ask the owner of this account to give you access.') >= 0, '403 shows the frozen no-access words');

    const d = await openPage(baseRoutes([], { 'GET /api/punch-tasks': { status: 503, body: { error: 'database_update_needed', detail: 'x' } } }));
    ok(/database update that has not been applied yet/.test(d.$('pl-open').innerHTML), 'a missing database update is said plainly');

    const r = await openPage(baseRoutes([], { '/api/team': { status: 403, body: { detail: 'owner only' } } }));
    ok(r.$('t_assignee').innerHTML.indexOf('>Me<') >= 0 && r.$('t_assignee').innerHTML.indexOf('Sam') < 0, 'a member without the roster can still assign themselves');
  }

  section('4. add, mark done, edit, delete');
  {
    let created = null;
    const routes = baseRoutes([task({ id: 'x1', title: 'Fix gate', due_date: dayOffset(2) })], {
      'POST /api/punch-tasks': body => { created = body; return { status: 201, body: task(Object.assign({ id: 'new1' }, body)) }; },
      'PATCH /api/punch-tasks/x1': body => ({ status: 200, body: task(Object.assign({ id: 'x1', title: 'Fix gate', due_date: dayOffset(2) }, body, body.status === 'done' ? { completed_at: '2026-12-03T09:00:00Z' } : {})) }),
      'DELETE /api/punch-tasks/x1': { status: 204, body: null },
    });
    const w = await openPage(routes);

    w.$('pl-save').click(); await settle();
    ok(/Write what needs doing first/.test(w.$('pl-form-msg').innerHTML), 'a title is required');
    eq(w.calls.filter(c => c.method === 'POST').length, 0, 'nothing sent without a title');

    w.$('t_title').value = '  Clean the gutters  ';
    w.$('t_priority').value = 'high';
    w.$('t_due').value = '2027-01-15';
    w.$('t_track').value = 'build';
    w.$('t_assignee').value = MATE;
    w.$('t_property').value = PROP;
    w.$('pl-save').click(); await settle();
    eq(created, { title: 'Clean the gutters', priority: 'high', due_date: '2027-01-15', track: 'build', assignee_user_id: MATE, property_id: PROP },
      'the create body: trimmed title, blanks left out');
    ok(w.$('pl-open').innerHTML.indexOf('Clean the gutters') >= 0, 'the new task shows');
    eq(w.$('t_title').value, '', 'the form is cleared');

    w.doc.querySelector('[data-act="toggle"][data-id="x1"]').click(); await settle();
    const patch = w.calls.filter(c => c.method === 'PATCH').pop();
    eq(patch.body, { status: 'done' }, 'mark done sends the status alone');
    ok(w.$('pl-done').innerHTML.indexOf('Fix gate') >= 0, 'it moves to the done group');

    w.doc.querySelector('[data-act="edit"][data-id="x1"]').click(); await settle();
    eq(w.$('t_title').value, 'Fix gate', 'edit fills the form');
    eq(w.$('pl-save').textContent, 'Save changes', 'the button says save');
    w.$('t_notes').value = 'Use the long ladder';
    w.$('pl-save').click(); await settle();
    eq(w.calls.filter(c => c.method === 'PATCH').pop().body, { notes: 'Use the long ladder' }, 'only the changed field goes up');

    w.doc.querySelector('[data-act="del"][data-id="x1"]').click(); await settle();
    ok(/This cannot be undone/.test(w.win.confirms.pop()), 'delete asks first');
    eq(w.calls.filter(c => c.method === 'DELETE').length, 1, 'then deletes');
    ok(w.$('pl-done').innerHTML.indexOf('Fix gate') < 0 && w.$('pl-open').innerHTML.indexOf('Fix gate') < 0, 'and the row is gone');

    const no = await openPage(routes, { confirm: false });
    no.doc.querySelector('[data-act="del"][data-id="x1"]').click(); await settle();
    eq(no.calls.filter(c => c.method === 'DELETE').length, 0, 'a no keeps the task');

    const refused = await openPage(baseRoutes([task({ id: 'y1', title: 'Theirs', created_by: MATE })], {
      'PATCH /api/punch-tasks/y1': { status: 403, body: { detail: 'only the task\'s creator or an admin can edit it' } },
      'POST /api/punch-tasks': { status: 422, body: { detail: "that person is not on this account's team, so the task cannot be assigned to them" } },
    }));
    refused.doc.querySelector('[data-act="toggle"][data-id="y1"]').click(); await settle();
    ok(/Only the person who added this task, or the person it's assigned to, can mark it done\./.test(refused.$('pl-msg').innerHTML), 'a 403 is plain words');
    ok(refused.$('pl-msg').innerHTML.indexOf('admin') < 0, 'not the server\'s internal wording');
    refused.$('t_title').value = 'Assign out'; refused.$('pl-save').click(); await settle();
    ok(/not on this account's team/.test(refused.$('pl-form-msg').textContent), 'a 422 says which value was refused');
  }

  section('4b. editing a task whose company or property is not in the pickers (review C-2)');
  {
    // a real <select> drops a value no option carries; mini_dom keeps any value, so do what the browser does
    const asBrowser = el => {
      const has = Array.from(el.querySelectorAll('option')).some(o => o.getAttribute('value') === el.value);
      if (!has) el.value = '';
    };
    const OTHER_PROP = '99999999-0000-0000-0000-000000000002';
    const routes = baseRoutes([task({ id: 'z1', title: 'Fix gate', entity_code: 'OLDCO_X', property_id: OTHER_PROP })], {
      '/api/entities': { status: 500, body: { detail: 'blip' } },
      'PATCH /api/punch-tasks/z1': body => ({ status: 200, body: task(Object.assign({ id: 'z1', title: 'Fix gate', entity_code: 'OLDCO_X', property_id: OTHER_PROP }, body)) }),
    });
    const w = await openPage(routes);
    w.doc.querySelector('[data-act="edit"][data-id="z1"]').click(); await settle();
    ['t_entity', 't_property', 't_assignee', 't_track', 't_priority'].forEach(id => asBrowser(w.$(id)));
    eq(w.$('t_entity').value, 'OLDCO_X', 'the company picker keeps the task\'s company');
    eq(w.$('t_property').value, OTHER_PROP, 'the property picker keeps the task\'s property');
    w.$('t_title').value = 'Fix the side gate';
    w.$('pl-save').click(); await settle();
    eq(w.calls.filter(c => c.method === 'PATCH').pop().body, { title: 'Fix the side gate' },
      'changing only the title sends only the title — the company and property stay linked');
  }

  section('4c. the done date is the viewer\'s own calendar day (review C-5)');
  {
    const saved = process.env.TZ;
    process.env.TZ = 'America/Chicago';
    try {
      // 8 pm Central on Dec 2 is 02:00 UTC on Dec 3
      const w = await openPage(baseRoutes([task({ id: 'd1', title: 'Late finish', status: 'done', completed_at: '2026-12-03T02:00:00+00:00' })]));
      const done = w.$('pl-done').innerHTML;
      ok(done.indexOf('Done Dec 2, 2026') >= 0, 'finished on Dec 2 local time says Dec 2 (got ' + done.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() + ')');
    } finally {
      if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved;
    }
  }

  section('5. filters');
  {
    const tasks = [
      task({ id: 'late', title: 'Late one', due_date: dayOffset(-2) }),
      task({ id: 'mine', title: 'For me', assignee_user_id: ME, track: 'legal' }),
      task({ id: 'plain', title: 'Plain' }),
    ];
    const w = await openPage(baseRoutes(tasks));
    w.$('f_overdue').checked = true; w.$('f_overdue').dispatchEvent(new Event('change', { bubbles: true }));
    let html = w.$('pl-open').innerHTML;
    ok(html.indexOf('Late one') >= 0 && html.indexOf('For me') < 0 && html.indexOf('Plain') < 0, 'overdue only');
    w.$('f_overdue').checked = false; w.$('f_who').value = 'me'; w.$('f_who').dispatchEvent(new Event('change', { bubbles: true }));
    html = w.$('pl-open').innerHTML;
    ok(html.indexOf('For me') >= 0 && html.indexOf('Late one') < 0, 'assigned to me');
    w.$('f_who').value = ''; w.$('f_track').value = 'build'; w.$('f_track').dispatchEvent(new Event('change', { bubbles: true }));
    ok(/No open tasks match these filters/.test(w.$('pl-open').innerHTML), 'a filter that hides everything says so');
  }

  section('6. the page itself');
  {
    ['FALLBACK_PUNCH_RAW', 'FALLBACK_DEBT', 'TD-0', 'Tech Debt', 'TECH_DEBT_REGISTER', 'PUNCH_LIST.md', 'Jerry', 'Ashley', 'TARS Work Tracker', 'ECH']
      .forEach(s => ok(PAGE.indexOf(s) < 0, 'no internal tracker text: ' + s));
    ok(/FLSettings\.mount\(\{tileId:'punch-list'\}\)/.test(PAGE), 'FLSettings is mounted for punch-list');
    const api = PAGE.indexOf('shared/fl-api.js'), punch = PAGE.indexOf('shared/fl-api-punch.js'), auth = PAGE.indexOf('shared/fl-auth.js');
    ok(auth >= 0 && api > auth && punch > api, 'fl-auth, then fl-api, then fl-api-punch');
    ok(PAGE.indexOf('artifact.css') >= 0, 'uses the shared artifact styles');
    const versions = Array.from(new Set((PAGE.match(/\?v=[\w.-]+/g) || [])));
    eq(versions, ['?v=' + require('fs').readFileSync(require('path').join(__dirname, '..', 'sw.js'), 'utf8').match(/tcc-tilehome-live-(\d+[a-z])/)[1]], 'one cache-bust token, the current one (the wave stamp in sw.js)');
    ok(!/\son[a-z]+\s*=/.test(PAGE.replace(/<script[\s\S]*?<\/script>/g, '')), 'no inline event handlers in the markup');
    ok(PUNCH_SRC.indexOf('fetch(') < 0, 'fl-api-punch.js never hand-rolls a fetch');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.log('  FAIL: crashed: ' + (e && e.stack || e)); process.exit(1); });
