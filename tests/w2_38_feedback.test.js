#!/usr/bin/env node
'use strict';
/* tests/w2_38_feedback.test.js — W2-38: the Feedback triage screen, the Resources screen and the Tenant Portal copy.

   Plain node, no dependencies:   node tests/w2_38_feedback.test.js      (exit 1 on any failure)

   What it proves:
     1. shared/fl-api-feedback.js: the query string, the paths and verbs each call sends, who counts as the triager,
        plain-words messages per status, plain labels for the stored codes.
     2. the Feedback screen, run in the mini DOM with a fake API:
          a member sees "the reports you filed", a status pill (no select), no reporter column, no punch button;
          the Foundation Layer seat sees every report, the reporter, a status select, "Make a punch task";
          the filter tabs ask the server for the right rows; a refused status change reverts and says why;
          promote posts once, updates the row and shows the server's sentence; a value is always escaped;
          the summary drives the counts; a failed load says so (never a false "no reports");
          no technical words on the screen, no inline event handler, no claim that TARS files punch tasks.
     3. the Resources screen: before the kind exists it says "not switched on yet" and draws no form; with the kind it
        mounts the shared records renderer for online_account, and no form field names a secret.
     4. the Tenant Portal says "Not built yet", offers nothing to buy, keeps its three cross-tile buttons.
   Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');
const { read, inlineScript } = require('./w2_30_tile_harness');

let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log('  FAIL: ' + m); } }
function eq(a, b, m) { ok(JSON.stringify(a) === JSON.stringify(b), m + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 15); i++) await tick(); }

function bodyMarkup(html) {
  const b = html.indexOf('<body>'), s = html.indexOf('<script', b);
  return html.slice(b + 6, s);
}

// One tile page in a fake window: the shared seam (when asked) runs first, then the page's own inline script.
function load(rel, marker, opts) {
  opts = opts || {};
  const html = read(rel);
  const doc = createDocument(bodyMarkup(html));
  const calls = [], posts = [], confirms = [], mounts = [];
  const win = {
    document: doc, console, setTimeout, clearTimeout, setImmediate, Promise, URL, Object, Array, String, Number, Date,
    JSON, Math, RegExp, isNaN, encodeURIComponent, decodeURIComponent, Error,
    location: { origin: 'https://board.test', hostname: 'board.test', href: 'https://board.test/x' },
    confirm: (q) => { confirms.push(q); return opts.confirm === undefined ? true : !!opts.confirm; },
  };
  win.window = win; win.top = win; win.self = win;
  win.parent = { postMessage(msg) { posts.push(msg); } };
  win.flApi = {
    authed: () => opts.authed !== false,
    authExpired: () => false,
    callX: (m, p, b) => {
      calls.push({ m, p, b });
      const r = opts.respond ? opts.respond(m, p, b) : null;
      return Promise.resolve(r || { ok: false, status: 0, data: null });
    },
  };
  if (opts.me !== undefined) win.flMe = { read: () => Promise.resolve(opts.me) };
  win.FLRecordsTile = { mount(cfg) { mounts.push(cfg); } };
  vm.createContext(win);
  (opts.shared || []).forEach((f) => vm.runInContext(read(f), win, { filename: f }));
  vm.runInContext(inlineScript(html, marker), win, { filename: rel });
  return { doc, win, calls, posts, confirms, mounts, html };
}
function text(doc) { return doc.body.textContent.replace(/\s+/g, ' '); }

const GENESIS = { ok: true, status: 200, data: { role: 'genesis', entity_codes: [] } };
const MEMBER = { ok: true, status: 200, data: { role: 'user', entity_codes: ['RIVERGATE_A'] } };
const SUMMARY = { ok: true, status: 200, data: { scope: 'all', total: 3, 'new': 2, triaged: 1, closed: 0, blockers_open: 1 } };
function rows() {
  return [
    { id: 'f1', severity: 'blocker', body: 'Rent roll is blank <b>after</b> sign-in', context: 'rent-roll', route: '/#rent-roll',
      user_agent: 'TestBrowser/1.0', status: 'new', created_at: '2026-12-01T15:00:00Z', reporter_email: 'tester@example.test',
      tenant_id: 'aaaaaaaa-0000-0000-0000-00000000000a', punch_task_id: null },
    { id: 'f2', severity: 'idea', body: 'Dark mode please', context: null, route: null, user_agent: null, status: 'triaged',
      created_at: '2026-12-02T15:00:00Z', reporter_email: 'other@example.test', tenant_id: null, punch_task_id: 'p9' },
  ];
}

(async () => {
  // ── 1. the shared seam ────────────────────────────────────────────────────────────────────
  section('1. shared/fl-api-feedback.js');
  {
    const t = load('layers/tenant-portal/artifact/index.html', 'W2-38 tenant portal', { shared: ['shared/fl-api-feedback.js'] });
    const FX = t.win.flFeedbackX;
    ok(FX && typeof FX.list === 'function', 'flFeedbackX is defined');
    eq(FX.query({}), '', 'no filters, no query');
    eq(FX.query({ status: 'new', severity: 'blocker', limit: 200, before: '', junk: 'x' }), '?status=new&severity=blocker&limit=200',
      'known filters only, blanks dropped');
    eq(FX.query({ tenant_id: 'a b' }), '?tenant_id=a%20b', 'values are encoded');
    await FX.list({ status: 'closed' });
    await FX.summary();
    await FX.setStatus('id/1', 'triaged');
    await FX.promote('f1');
    eq(t.calls.map((c) => c.m + ' ' + c.p), ['GET /api/feedback?status=closed', 'GET /api/feedback/summary',
      'PATCH /api/feedback/id%2F1', 'POST /api/feedback/f1/promote'], 'paths and verbs');
    eq(t.calls[2].b, { status: 'triaged' }, 'setStatus sends only the status');
    eq(t.calls[3].b, {}, 'promote sends an empty body by default');
    ok(FX.isTriager(GENESIS) && !FX.isTriager(MEMBER) && !FX.isTriager({ ok: false, status: 404, data: null }) && !FX.isTriager(null),
      'only role genesis is the triager; an unknown answer is not');
    ok(/Foundation Layer team/.test(FX.message({ status: 403 }, 'status')), '403 on status names who can');
    ok(/database update/.test(FX.message({ status: 503 }, 'load')), '503 says a database update is missing');
    eq(FX.message({ status: 409, data: { detail: 'This report is already a punch task.' } }, 'promote'),
      'This report is already a punch task.', '409 passes the server sentence');
    ok(/server/.test(FX.message({ status: 500 }, 'load')), '500 is a plain server sentence');
    eq([FX.severityLabel('blocker'), FX.statusLabel('triaged'), FX.statusLabel('new')], ['Blocker', 'Being worked', 'New'],
      'plain labels');
    eq(FX.VIEWS.map((v) => v[0]), ['all', 'new', 'blockers', 'triaged', 'closed'], 'the filter tabs');
  }

  // ── 2. the Feedback screen ────────────────────────────────────────────────────────────────
  section('2. Feedback screen — member');
  const REL = 'layers/feedback/artifact/index.html', MARK = 'W2-38 feedback screen';
  {
    const t = load(REL, MARK, { shared: ['shared/fl-api-feedback.js'], me: MEMBER, respond: (m, p) => {
      if (p === '/api/feedback/summary') return { ok: true, status: 200, data: { scope: 'own', total: 1, 'new': 1, triaged: 0, closed: 0, blockers_open: 1 } };
      if (m === 'GET') return { ok: true, status: 200, data: [rows()[0]] };
      return null;
    } });
    await settle();
    const s = text(t.doc);
    ok(/the reports you filed/.test(s), 'a member is told they see their own reports');
    ok(!t.doc.querySelector('.fb-statussel'), 'no status select for a member');
    ok(t.doc.querySelector('.fb-pill') && /New/.test(t.doc.querySelector('.fb-pill').textContent), 'a plain status pill instead');
    ok(!t.doc.querySelector('[data-promote]'), 'no punch-task button for a member');
    ok(!/REPORTED BY/.test(s) && !/tester@example.test/.test(s), 'no reporter column for a member');
    ok(t.calls.some((c) => c.p === '/api/feedback?limit=200'), 'the list asks for up to 200 reports');
    ok(t.doc.getElementById('fb-how-triager').style.display === 'none', 'the triager help stays hidden');
    // escaping: the <b> in the body is text, not markup
    ok(!t.doc.querySelector('.fb-body b') && /<b>after<\/b>/.test(t.doc.querySelector('.fb-body').textContent),
      'report text is escaped');
  }

  section('2b. Feedback screen — the Foundation Layer seat');
  {
    let patchAnswer = { ok: true, status: 200, data: { id: 'f1', status: 'triaged' } };
    const t = load(REL, MARK, { shared: ['shared/fl-api-feedback.js'], me: GENESIS, respond: (m, p, b) => {
      if (p === '/api/feedback/summary') return SUMMARY;
      if (m === 'GET' && p.indexOf('/api/feedback?') === 0) {
        const all = rows();
        if (p.indexOf('severity=blocker') >= 0) return { ok: true, status: 200, data: all.filter((r) => r.severity === 'blocker') };
        return { ok: true, status: 200, data: all };
      }
      if (m === 'PATCH') return patchAnswer;
      if (m === 'POST' && /\/promote$/.test(p)) {
        return { ok: true, status: 201, data: { feedback: { id: 'f1', status: 'triaged', punch_task_id: 'p1' },
          punch_task: { id: 'p1', title: 'Feedback: x', status: 'open' }, link_saved: true,
          detail: 'The punch task was made and the report is marked triaged.' } };
      }
      return null;
    } });
    await settle();
    let s = text(t.doc);
    ok(/every report from every account/.test(s), 'the triager is told they see every report');
    ok(/REPORTED BY/.test(s) && /tester@example\.test/.test(s), 'the reporter column shows the filer');
    eq(t.doc.querySelectorAll('.fb-statussel').length, 2, 'a status select per row');
    eq(t.doc.querySelectorAll('[data-promote]').length, 1, 'one punch-task button (the other row is already on the list)');
    ok(t.doc.querySelector('[data-promote="f1"]'), 'the button is on the row with no punch task');
    ok(/On the punch list/.test(s), 'the promoted row says it is on the punch list');
    // the summary drives the counts
    const kpis = t.doc.getElementById('fb-kpis').textContent.replace(/\s+/g, ' ');
    ok(/NEW2not/.test(kpis) && /BLOCKERS1open/.test(kpis) && /BEING WORKED1in/.test(kpis) && /CLOSED0done/.test(kpis), 'counts from the summary: ' + kpis);

    // details toggle shows the page, browser and account
    t.doc.querySelector('[data-more="f1"]').click();
    s = text(t.doc);
    ok(/Page: \/#rent-roll/.test(s) && /Browser: TestBrowser\/1\.0/.test(s) && /Account: aaaaaaaa/.test(s), 'details show page, browser, account');

    // a filter tab asks the server
    const before = t.calls.length;
    t.doc.querySelector('[data-view="blockers"]').click();
    await settle();
    ok(t.calls.slice(before).some((c) => c.p === '/api/feedback?severity=blocker&limit=200'), 'Blockers asks for severity=blocker');
    eq(t.doc.querySelector('[data-view="blockers"]').getAttribute('aria-pressed'), 'true', 'the tab shows as chosen');
    eq(t.doc.querySelectorAll('#fb-rows tr').length, 1, 'only the blocker row is drawn');

    // a refused status change reverts and says why
    patchAnswer = { ok: false, status: 403, data: { detail: 'nope' } };
    const sel = t.doc.querySelector('.fb-statussel');
    sel.value = 'closed';
    sel.dispatchEvent(new (require('./mini_dom').Event)('change', { bubbles: true }));
    await settle();
    eq(sel.value, 'new', 'the select went back to the saved status');
    ok(/Foundation Layer team/.test(t.doc.getElementById('fb-msg').textContent) && /unchanged/.test(t.doc.getElementById('fb-msg').textContent),
      'and the screen says why');

    // a saved status change
    patchAnswer = { ok: true, status: 200, data: { id: 'f1', status: 'triaged' } };
    const sel2 = t.doc.querySelector('.fb-statussel');
    sel2.value = 'triaged';
    sel2.dispatchEvent(new (require('./mini_dom').Event)('change', { bubbles: true }));
    await settle();
    ok(/Saved: Being worked/.test(t.doc.getElementById('fb-msg').textContent), 'a saved change says so in plain words');
    eq(t.calls.filter((c) => c.m === 'PATCH').pop().b, { status: 'triaged' }, 'the PATCH sent the new status');

    // promote
    t.doc.querySelector('[data-promote="f1"]').click();
    await settle();
    eq(t.confirms.length, 1, 'promote asks first');
    eq(t.calls.filter((c) => c.m === 'POST').length, 1, 'promote posts once');
    ok(/punch task was made/.test(t.doc.getElementById('fb-msg').textContent), "the server's sentence is shown");
    ok(!t.doc.querySelector('[data-promote="f1"]') && /On the punch list/.test(text(t.doc)), 'the row now says it is on the punch list');

    // the punch-list button asks the board to open the tile
    t.doc.querySelector('[data-open="punch-list"]').click();
    ok(t.posts.some((p) => p && p.type === 'tcc:open-layer' && p.layer === 'punch-list'), 'Punch List opens through the board');
  }

  section('2c. Feedback screen — declined promote, failed load, signed out');
  {
    const t = load(REL, MARK, { shared: ['shared/fl-api-feedback.js'], me: GENESIS, confirm: false, respond: (m, p) => {
      if (p === '/api/feedback/summary') return SUMMARY;
      if (m === 'GET') return { ok: true, status: 200, data: rows() };
      return null;
    } });
    await settle();
    t.doc.querySelector('[data-promote="f1"]').click();
    await settle();
    eq(t.calls.filter((c) => c.m === 'POST').length, 0, 'saying no to the question sends nothing');
  }
  {
    const t = load(REL, MARK, { shared: ['shared/fl-api-feedback.js'], me: MEMBER, respond: () => ({ ok: false, status: 500, data: null }) });
    await settle();
    const s = text(t.doc);
    ok(/Something went wrong on the server/.test(s), 'a failed load says so');
    ok(!/not filed any reports/.test(s) && !/No reports/.test(s), 'and never claims there are no reports');
    eq(t.doc.getElementById('fb-kpis').innerHTML, '', 'no counts are made up');
  }
  {
    const t = load(REL, MARK, { shared: ['shared/fl-api-feedback.js'], authed: false });
    await settle();
    ok(/Sign in to the Command Center/.test(text(t.doc)), 'signed out: asked to sign in');
    eq(t.calls.length, 0, 'signed out: nothing is asked of the server');
  }
  {
    const t = load(REL, MARK, { shared: ['shared/fl-api-feedback.js'], me: MEMBER, respond: (m, p) =>
      (m === 'GET' && p !== '/api/feedback/summary') ? { ok: true, status: 200, data: [] } : null });
    await settle();
    ok(/You have not filed any reports yet/.test(text(t.doc)), 'an empty list says so for a member');
  }

  section('2e. Feedback screen — a promote whose link was not kept, and a cut list');
  {
    // before patch 061 the server makes the task but cannot keep the link: the button must not come back
    const t = load(REL, MARK, { shared: ['shared/fl-api-feedback.js'], me: GENESIS, respond: (m, p) => {
      if (p === '/api/feedback/summary') return SUMMARY;
      if (m === 'GET') return { ok: true, status: 200, data: rows() };
      if (m === 'POST') return { ok: true, status: 201, data: { feedback: { id: 'f1', status: 'triaged', punch_task_id: null },
        punch_task: { id: 'p1' }, link_saved: false, detail: 'The punch task was made and the report is marked triaged, but the link between them could not be saved.' } };
      return null;
    } });
    await settle();
    t.doc.querySelector('[data-promote="f1"]').click();
    await settle();
    eq(t.calls.filter((c) => c.m === 'POST').length, 1, 'promote posted once');
    ok(!t.doc.querySelector('[data-promote="f1"]'), 'link not kept: the punch-task button does not come back');
    eq(t.doc.getElementById('fb-rows').querySelectorAll('[data-open="punch-list"]').length, 2, 'both rows now say they are on the punch list');
    ok(/could not be saved/.test(t.doc.getElementById('fb-msg').textContent), "the server's sentence says the link is missing");
  }
  {
    // a full page of 200 means older reports may exist: say so and offer them
    const mk = (n, off) => Array.from({ length: n }, (_, i) => ({ id: 'r' + (off + i), severity: 'bug', body: 'report ' + (off + i),
      status: 'new', created_at: '2026-11-' + String(28 - Math.floor((off + i) / 100)).padStart(2, '0') + 'T12:00:00Z', punch_task_id: null }));
    const pages = { first: mk(200, 0), second: mk(50, 200) };
    const t = load(REL, MARK, { shared: ['shared/fl-api-feedback.js'], me: GENESIS, respond: (m, p) => {
      if (p === '/api/feedback/summary') return { ok: true, status: 200, data: { scope: 'all', total: 250, 'new': 250, triaged: 0, closed: 0, blockers_open: 0 } };
      if (m === 'GET' && p.indexOf('before=') >= 0) return { ok: true, status: 200, data: pages.second };
      if (m === 'GET') return { ok: true, status: 200, data: pages.first };
      return null;
    } });
    await settle();
    const page = t.doc.getElementById('fb-page');
    ok(page.style.display !== 'none' && /Showing the newest 200 of 250 reports/.test(page.textContent),
      'a cut list says so: ' + page.textContent);
    eq(t.doc.querySelectorAll('#fb-rows tr').length, 200, '200 rows drawn');
    t.doc.querySelector('[data-older]').click();
    await settle();
    const older = t.calls.filter((c) => c.m === 'GET' && c.p.indexOf('before=') >= 0);
    eq(older.length, 1, 'Show older asks once');
    eq(older[0] && older[0].p, '/api/feedback?limit=200&before=' + encodeURIComponent(pages.first[199].created_at) + '&before_id=r199',
      'older asks for rows before the last one shown (time, then id)');
    eq(t.doc.querySelectorAll('#fb-rows tr').length, 250, 'the older rows are added below');
    ok(page.style.display === 'none' && !t.doc.querySelector('[data-older]'), 'a short page: nothing more to offer');
  }
  {
    // a short list is the whole list: no paging line
    const t = load(REL, MARK, { shared: ['shared/fl-api-feedback.js'], me: GENESIS, respond: (m, p) => {
      if (p === '/api/feedback/summary') return SUMMARY;
      if (m === 'GET') return { ok: true, status: 200, data: rows() };
      return null;
    } });
    await settle();
    ok(t.doc.getElementById('fb-page').style.display === 'none', 'a short list: no "showing the newest" line');
  }
  {
    const t = load('layers/tenant-portal/artifact/index.html', 'W2-38 tenant portal', { shared: ['shared/fl-api-feedback.js'] });
    eq(t.win.flFeedbackX.query({ before: '2026-12-01T00:00:00Z', before_id: 'abc', limit: 200 }),
      '?limit=200&before=2026-12-01T00%3A00%3A00Z&before_id=abc', 'the page cursor is sent');
  }

  section('2d. Feedback page words and safety');
  {
    const html = read(REL);
    ok(!/onclick=|onchange=/i.test(html), 'no inline event handlers');
    ok(!/RLS|owner-scoped|\/api\/feedback|admin sees/i.test(html.replace(/<script[\s\S]*?<\/script>/g, '')),
      'no technical words in the page markup');
    ok(!/TARS folds/.test(html), 'no claim that TARS files punch tasks on its own');
    ok(/shared\/fl-api-feedback\.js\?v=/.test(html) && html.indexOf('fl-api-feedback.js') > html.indexOf('shared/fl-api.js'),
      'the feedback seam loads after fl-api.js');
    ok(/FLSettings\.mount\(\{tileId:'feedback'\}\)/.test(html), 'the tile settings are mounted');
    const sw = read('sw.js');
    ok(sw.indexOf("'./shared/fl-api-feedback.js'") >= 0, 'sw.js precaches the new seam');
  }

  // ── 3. Resources ──────────────────────────────────────────────────────────────────────────
  section('3. Resources screen');
  const RREL = 'layers/resources/artifact/index.html', RMARK = 'W2-38 Resources screen';
  {
    const t = load(RREL, RMARK, { respond: (m, p) => p === '/api/admin-records/kinds'
      ? { ok: true, status: 200, data: { source: 'table', kinds: [{ kind: 'vendor', gate: 'none' }] } } : null });
    await settle();
    ok(/NOT SWITCHED ON YET/.test(text(t.doc)) && /database update/.test(text(t.doc)), 'before patch 062: not switched on yet');
    eq(t.mounts.length, 0, 'and no form that cannot save');
  }
  {
    const t = load(RREL, RMARK, { respond: (m, p) => p === '/api/admin-records/kinds'
      ? { ok: true, status: 200, data: { source: 'table', kinds: [{ kind: 'vendor' }, { kind: 'online_account', gate: 'none' }] } } : null });
    await settle();
    eq(t.mounts.length, 1, 'with the kind: the records renderer is mounted');
    const cfg = t.mounts[0] || {};
    eq(cfg.kind, 'online_account', 'for online_account');
    const keys = (cfg.fields || []).map((f) => f.key);
    eq(keys, ['url', 'account_last4', 'login_holder', 'login_location', 'contact'], 'the fields');
    const SECRET_SUB = ['password', 'passwd', 'passcode', 'passphrase', 'secret', 'token', 'apikey', 'privatekey'];
    const SECRET_WORD = ['pass', 'pw', 'pwd', 'key', 'keys', 'pin', 'pins', 'pincode'];
    keys.concat([cfg.labelLabel]).forEach((k) => {
      const flat = String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
      const words = String(k).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/);
      ok(!SECRET_SUB.some((w) => flat.indexOf(w) >= 0) && !words.some((w) => SECRET_WORD.indexOf(w) >= 0), k + ' names no secret');
    });
    const l4 = (cfg.fields || []).find((f) => f.key === 'account_last4') || {};
    eq(l4.digits, 4, 'the account number field takes exactly 4 digits');
  }
  {
    const t = load(RREL, RMARK, { respond: () => ({ ok: false, status: 404, data: null }) });
    await settle();
    ok(/NOT SWITCHED ON YET/.test(text(t.doc)), 'an older server without the kinds list: not switched on');
    eq(t.mounts.length, 0, 'no form');
  }
  {
    const t = load(RREL, RMARK, { respond: () => ({ ok: false, status: 0, data: null }) });
    await settle();
    ok(/COULD NOT CHECK/.test(text(t.doc)), 'no answer: says it could not check');
  }
  {
    const t = load(RREL, RMARK, { authed: false });
    await settle();
    eq(t.mounts.length, 1, 'signed out: the renderer is mounted (it shows the sign-in card)');
    eq(t.calls.length, 0, 'signed out: nothing is asked');
  }
  {
    const html = read(RREL);
    ok(!/onclick=|onchange=/i.test(html), 'Resources: no inline event handlers');
    ok(/FLSettings\.mount\(\{tileId:'resources'\}\)/.test(html), 'Resources: tile settings mounted');
  }

  // ── 4. Tenant Portal ──────────────────────────────────────────────────────────────────────
  section('4. Tenant Portal');
  {
    const PREL = 'layers/tenant-portal/artifact/index.html';
    const html = read(PREL);
    const t = load(PREL, 'W2-38 tenant portal', {});
    const s = text(t.doc);
    ok(/Not built yet/.test(s) && /can’t sign in/.test(s), 'says it is not built and renters cannot sign in');
    ok(!/purchase|demo|activated|Sample preview/i.test(html), 'no purchase or demo wording');
    ok(!/onclick=/i.test(html), 'no inline event handlers');
    ['rent-roll', 'maintenance', 'document-navigator'].forEach((id) => {
      const b = t.doc.querySelector('[data-open="' + id + '"]');
      ok(!!b, 'keeps the ' + id + ' button');
      if (b) b.click();
      ok(t.posts.some((p) => p && p.layer === id), id + ' opens through the board');
    });
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: threw ' + (e && e.stack || e)); process.exit(1); });
