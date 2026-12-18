#!/usr/bin/env node
'use strict';
/* tests/w6_int_review_board.test.js — Wave 6 step-6B review fixes (board).

   Plain node, no dependencies, no network:   node tests/w6_int_review_board.test.js   (exit 1 on any failure)

     1  RB-3: every postMessage in the shared/ helpers that tile pages load names the board's own origin (the W6-08
        messaging rule, now over shared/*.js too); the business plan's "Open Lender Packet" no longer posts to '*'
     2  RB-1: the Maintenance edit drawer is a real modal dialog: focus moves to its heading, the page behind is inert,
        Tab wraps inside, Escape and Close give focus back to the Edit button (found again after a redraw), a deleted
        job sends focus to the list, the report card owns Escape while it is open, the kept report button stays usable

   The Maintenance screen runs in a vm sandbox over tests/mini_dom.js with a fake API. Made-up data only ("Rivergate"). */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument, Event } = require('./mini_dom');
const { scanMessaging } = require('./w6_08_sweep_rules');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 12); i++) await tick(); }

(async function main() {
  /* ── 1 ── */
  section('1. RB-3: shared helpers post to the board\'s own origin');
  {
    const files = fs.readdirSync(path.join(ROOT, 'shared')).filter((f) => f.endsWith('.js'));
    ok(files.length > 10 && files.indexOf('fl-api-plans.js') >= 0, 'the shared helpers are found (' + files.length + ')');
    const hits = [];
    files.forEach((f) => { scanMessaging('shared/' + f, read('shared/' + f)).forEach((h) => hits.push(h.file + ':' + h.line + ' ' + h.snippet)); });
    eq(hits, [], 'no shared helper posts to anything but location.origin / ownOrigin(), and every listener checks origin and source');
    const plans = read('shared/fl-api-plans.js');
    ok(plans.indexOf("'lender-packet' }, '*')") < 0 && plans.indexOf("'lender-packet' }, ownOrigin())") > 0, 'Open Lender Packet posts to ownOrigin(), not *');
    // the helper answers the page's own origin, and '/' (same origin) when the page has none
    const fn = /function ownOrigin\(\)\{[^}]*\}/.exec(plans);
    ok(!!fn, 'fl-api-plans.js carries the ownOrigin() helper');
    const run = (loc) => (fn ? vm.runInNewContext(fn[0] + '; ownOrigin()', { window: { location: loc } }) : '(no helper)');
    eq(run({ origin: 'https://board.example.test' }), 'https://board.example.test', 'ownOrigin() is the page origin');
    eq(run({ origin: 'null' }), '/', "an opaque 'null' origin falls back to '/'");
    eq(run(undefined), '/', 'no location falls back to /');
  }

  /* ── 2 ── */
  section('2. RB-1: the Maintenance edit drawer is a modal dialog');
  const html = read('layers/maintenance/artifact/index.html');
  const bodyHtml = /<body>([\s\S]*?)<script/.exec(html)[1];
  const WOS = [
    { id: 'w1', status: 'open', priority: 'med', property_id: 'p1', created_at: '2026-12-01T10:00:00Z', details: { summary: 'Leaking trap' } },
    { id: 'w2', status: 'open', priority: 'low', created_at: '2026-12-02T10:00:00Z', details: { summary: 'Repaint fence' } },
  ];
  function world(opts) {
    opts = opts || {};
    const doc = createDocument(bodyHtml + (opts.extra || ''));
    const wos = JSON.parse(JSON.stringify(WOS));
    const answer = (status, data) => Promise.resolve({ ok: status >= 200 && status < 300, status, data });
    const win = {
      document: doc, console, URL, setTimeout, clearTimeout,
      location: { origin: 'https://board.example.test', href: 'https://board.example.test/layers/maintenance/artifact/index.html' },
      confirm: () => true, open() {}, addEventListener() {},
    };
    win.window = win;
    win.parent = { postMessage() {} };
    win.flApi = {
      authed: () => true, authExpired: () => false,
      callX: (method, url, body) => {
        if (method === 'GET' && url === '/api/work-orders') return answer(200, wos);
        if (method === 'GET') return answer(200, []);
        if (method === 'PATCH') { const id = decodeURIComponent(url.split('/').pop()); const w = wos.find((x) => x.id === id); Object.assign(w, body); return answer(200, JSON.parse(JSON.stringify(w))); }
        if (method === 'DELETE') return answer(204, {});
        return answer(404, { detail: 'Not Found' });
      },
    };
    win.flProperties = { list: () => Promise.resolve([{ id: 'p1', address: '12 Rivergate Ln' }]) };
    win.flEntities = { list: () => Promise.resolve([]) };
    win.flRecords = { listX: () => answer(200, []) };
    win.flDocuments = { list: () => answer(200, []) };
    const ctx = vm.createContext(win);
    vm.runInContext(read('shared/fl-labels.js'), ctx, { filename: 'fl-labels.js' });
    vm.runInContext(read('layers/maintenance/artifact/wo-logic.js'), ctx, { filename: 'wo-logic.js' });
    vm.runInContext(read('layers/maintenance/artifact/maintenance.js'), ctx, { filename: 'maintenance.js' });
    return { doc, win, M: win.FLMaint, $: (id) => doc.getElementById(id) };
  }
  const click = (el) => el.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }));
  function key(doc, k, extra) {
    const ev = new Event('keydown', Object.assign({ bubbles: true, cancelable: true, key: k }, extra || {}));
    (doc.activeElement || doc.body).dispatchEvent(ev);
    return ev;
  }
  const editBtn = (W, id) => Array.from(W.doc.querySelectorAll('[data-edit]')).find((b) => b.getAttribute('data-edit') === id);
  const wrap = (W) => W.doc.querySelector('.art-wrap');

  {
    const W = world();
    await settle();
    const d = W.$('wo-drawer');
    eq([d.getAttribute('role'), d.getAttribute('aria-modal')], ['dialog', 'true'], 'the drawer is marked a modal dialog');
    const opener = editBtn(W, 'w1');
    ok(!!opener, 'the list has an Edit button for the job');
    opener.focus();
    click(opener);
    await settle();
    ok(!d.hidden, 'Edit opens the drawer');
    eq(W.doc.activeElement && W.doc.activeElement.id, 'wo-ed-title', 'focus moves into the drawer, onto its heading');
    eq(W.$('wo-ed-title').getAttribute('tabindex'), '-1', 'the heading takes focus without joining the Tab order');
    ok(wrap(W).hasAttribute('inert'), 'the page behind the drawer is inert');
    ok(!d.hasAttribute('inert'), 'the drawer itself is not');
    // Tab wraps inside the drawer
    const inside = Array.from(d.querySelectorAll('button, input, select, textarea')).filter((n) => !n.disabled);
    ok(inside.length > 2, 'the drawer has controls to move through (' + inside.length + ')');
    let ev = key(W.doc, 'Tab');
    ok(ev.defaultPrevented && W.doc.activeElement === inside[0], 'Tab from the heading goes to the first control in the drawer');
    const last = inside[inside.length - 1];
    last.focus();
    ev = key(W.doc, 'Tab');
    ok(ev.defaultPrevented && W.doc.activeElement === inside[0], 'Tab from the last control wraps to the first');
    ev = key(W.doc, 'Tab', { shiftKey: true });
    ok(ev.defaultPrevented && W.doc.activeElement === last, 'Shift+Tab from the first control wraps to the last');
    // Escape closes and gives focus back
    key(W.doc, 'Escape');
    ok(d.hidden, 'Escape closes the drawer');
    ok(W.doc.activeElement === opener, 'focus goes back to the Edit button that opened it');
    ok(!wrap(W).hasAttribute('inert'), 'the page is reachable again');
    ev = key(W.doc, 'Tab');
    ok(!ev.defaultPrevented, 'with the drawer closed, Tab is the browser\'s again');

    // Close (×) after a save that redraws the list: the same job's fresh Edit button gets focus
    editBtn(W, 'w1').focus();
    click(editBtn(W, 'w1'));
    await settle();
    W.$('ed_notes').value = 'call before 9';
    click(W.$('wo-edit-save'));
    await settle();
    W.M.setKnobs(null);   // the rows are redrawn: the old button is gone
    ok(!W.doc.body.contains(opener) && !!editBtn(W, 'w1'), 'the list was redrawn with a fresh Edit button');
    click(d.querySelector('[data-close-drawer]'));
    ok(d.hidden, 'Close shuts the drawer');
    ok(W.doc.activeElement === editBtn(W, 'w1') && W.doc.activeElement.getAttribute('data-edit') === 'w1', 'focus lands on that job\'s Edit button, found again after the redraw');
    ok(!wrap(W).hasAttribute('inert'), 'and nothing is left inert');
  }

  {
    // a deleted job: focus goes to the work-order list
    const W = world();
    await settle();
    editBtn(W, 'w2').focus();
    click(editBtn(W, 'w2'));
    await settle();
    // the row's own Delete button, pressed from code (the inert page stops people, not a dispatched event)
    click(Array.from(W.doc.querySelectorAll('[data-del]')).find((b) => b.getAttribute('data-del') === 'w2'));
    await settle();
    ok(W.$('wo-drawer').hidden, 'deleting the open job closes the drawer');
    ok(!editBtn(W, 'w2'), 'the job is gone from the list');
    const card = W.$('wo-rows').closest('.card');
    ok(W.doc.activeElement === card && card.getAttribute('tabindex') === '-1', 'focus goes to the work-order list, not lost on the page');
    ok(!wrap(W).hasAttribute('inert'), 'nothing is left inert');
  }

  {
    // the tester's report button and card: kept out of inert; while the card is open it owns Escape
    const extra = '<button type="button" id="fl-report-btn">Report an issue</button><div id="fl-report-modal" class="open"><button type="button" id="rep-x">Close</button></div>';
    const W = world({ extra });
    await settle();
    editBtn(W, 'w1').focus();
    click(editBtn(W, 'w1'));
    await settle();
    ok(!W.$('fl-report-btn').hasAttribute('inert') && !W.$('fl-report-modal').hasAttribute('inert'), 'the report button and card are never made inert');
    W.$('rep-x').focus();
    key(W.doc, 'Escape');
    ok(!W.$('wo-drawer').hidden, 'Escape with the report card open leaves the drawer open (the card is on top)');
    const ev = key(W.doc, 'Tab');
    ok(!ev.defaultPrevented, 'Tab inside the open report card is left to it');
    W.$('fl-report-modal').classList.remove('open');
    W.$('fl-report-btn').focus();
    const ev2 = key(W.doc, 'Tab');
    ok(!ev2.defaultPrevented, 'Tab from the kept report button is not pulled back');
    W.$('wo-ed-title').focus();
    key(W.doc, 'Escape');
    ok(W.$('wo-drawer').hidden, 'with the card shut, Escape closes the drawer');
  }

  console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('CRASH ' + (e && e.stack || e)); process.exit(1); });
