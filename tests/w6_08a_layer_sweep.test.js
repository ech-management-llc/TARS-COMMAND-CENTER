'use strict';
/* tests/w6_08a_layer_sweep.test.js — the layer sweep over the lasso A tiles (W6-08a). Plain node, no dependencies.

   1. every static rule in tests/w6_08_sweep_rules.js over every LASSO_A file, plus the inventory rule (every
      layer is owned by exactly one of the two jobs); a hit prints file:line and fails
   2. iframe messaging: Sell / Exit and Insurance post only to the board's own origin; a view-config message
      from another site changes nothing, the same message from the board hides the section (Sell / Exit,
      Reserves & CapEx — Insurance has no view-config listener), and an odd target is skipped
   3. Sell / Exit's escaper escapes all five characters (the apostrophe was missing)
   4. what the server sends stays text: Financials, Property File, Calendar and Rent Roll run against a server whose
      every field is markup ('"'><img src=x onerror=alert(1)>'); no <img> appears and the words are shown
   5. a refusal (403) is never "nothing here": Rent Roll says it is not shared, Goals shows no "No goals yet"

       node tests/w6_08a_layer_sweep.test.js        (exit 1 on any failure)
   Made-up data only. */
const vm = require('vm');
const R = require('./w6_08_sweep_rules');
const P = require('./w6_08_page_harness');

let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log('  FAIL: ' + m); } }
function section(t) { console.log(t); }
const ORIGIN = P.ORIGIN;
function viewMsg(origin, win, target) {
  return { origin, source: win.parent, data: { type: 'tcc:viewcfg', ops: [{ type: 'remove', target_type: 'section', target }] } };
}
function sectionShown(doc, name) {
  const el = doc.querySelector('[data-view-section="' + name + '"]');
  return !!el && String(el.style.display).trim() !== 'none';
}

(async () => {
  section('1. the static rules over LASSO_A, and the inventory');
  {
    const hits = R.scanDirs(R.LASSO_A).concat(R.scanInventory());
    if (hits.length) console.log(R.report(hits));
    ok(hits.length === 0, hits.length + ' sweep rule hit(s) in the lasso A tiles');
    ok(R.LASSO_A.length === 24, 'LASSO_A names its 24 tiles (' + R.LASSO_A.length + ')');
    const ctl = R.scanDirs(R.LASSO_A).filter((h) => h.rule === 'controls');
    ok(ctl.length === 0, 'every form control in the lasso A tiles has a label');
  }

  section('2. iframe messaging: own origin only');
  {
    const t = P.runPage('layers/sell-exit/artifact/index.html');
    await t.settle();
    ok(t.errors.length === 0, 'Sell / Exit runs: ' + t.errors.join('; '));
    t.win.flOpen('property-file');
    ok(t.posts.length >= 2, 'Sell / Exit posted (view-config request and a cross-link): ' + t.posts.length);
    ok(t.posts.every((p) => p.origin === ORIGIN), 'every Sell / Exit post goes to ' + ORIGIN + ' (got ' + t.posts.map((p) => p.origin).join(', ') + ')');
    ok(t.posts.some((p) => p.msg.type === 'tcc:open-layer' && p.msg.layer === 'property-file'), 'the cross-link asks the board to open Property File');
    t.dispatch('message', viewMsg('https://evil.test', t.win, '1031'));
    ok(sectionShown(t.doc, '1031'), 'a view-config message from another site leaves the section shown');
    t.dispatch('message', { origin: ORIGIN, source: { postMessage() {} }, data: viewMsg(ORIGIN, t.win, '1031').data });
    ok(sectionShown(t.doc, '1031'), 'a message from the right origin but another window leaves it shown');
    t.dispatch('message', viewMsg(ORIGIN, t.win, '1031'));
    ok(!sectionShown(t.doc, '1031'), 'the same message from the board hides it');
    // a target that would break out of the selector and hide another section is skipped whole
    t.dispatch('message', viewMsg(ORIGIN, t.win, 'zzz"],[data-view-section="recommendations'));
    ok(t.errors.length === 0 && sectionShown(t.doc, 'recommendations'), 'a target that breaks out of the selector cannot hide another section');
  }
  {
    const t = P.runPage('layers/insurance/artifact/index.html', { routes: { 'GET /api/insurance': { status: 200, data: [] } } });
    await t.settle();
    ok(t.errors.length === 0, 'Insurance runs: ' + t.errors.join('; '));
    t.win.flOpen('property-file');
    ok(t.posts.length >= 1 && t.posts.every((p) => p.origin === ORIGIN), 'every Insurance post goes to ' + ORIGIN + ' (got ' + t.posts.map((p) => p.origin).join(', ') + ')');
  }
  {
    const t = P.runPage('layers/reserves-capex/artifact/index.html', { routes: { 'GET /api/reserves': { status: 200, data: [] } } });
    await t.settle();
    ok(t.errors.length === 0, 'Reserves & CapEx runs: ' + t.errors.join('; '));
    ok(t.posts.length >= 1 && t.posts.every((p) => p.origin === ORIGIN), 'every Reserves & CapEx post goes to ' + ORIGIN);
    t.dispatch('message', viewMsg('https://evil.test', t.win, 'forecast'));
    ok(sectionShown(t.doc, 'forecast'), 'Reserves & CapEx: another site cannot hide a section');
    t.dispatch('message', viewMsg(ORIGIN, t.win, 'forecast'));
    ok(!sectionShown(t.doc, 'forecast'), 'Reserves & CapEx: the board can');
  }

  {
    // Goals & Growth builds the selector into a variable first: the target check still holds
    const t = P.runPage('layers/goals-growth/artifact/index.html', { routes: P.poisonRoutes() });
    await t.settle(30);
    ok(t.errors.length === 0, 'Goals & Growth runs: ' + t.errors.join('; '));
    ok(sectionShown(t.doc, 'milestones'), 'Goals & Growth: the milestones section starts shown');
    t.dispatch('message', viewMsg('https://evil.test', t.win, 'milestones'));
    ok(sectionShown(t.doc, 'milestones'), 'Goals & Growth: another site cannot hide a section');
    t.dispatch('message', viewMsg(ORIGIN, t.win, 'zzz"],[data-view-section="milestones'));
    ok(t.errors.length === 0 && sectionShown(t.doc, 'milestones'), 'Goals & Growth: a target that breaks out of the selector cannot hide another section');
    t.dispatch('message', viewMsg(ORIGIN, t.win, 'milestones'));
    ok(!sectionShown(t.doc, 'milestones'), 'Goals & Growth: the board can hide it');
  }

  section('3. Sell / Exit escapes all five characters');
  {
    const html = P.read('layers/sell-exit/artifact/index.html');
    const m = /function esc2\(s\)\{[^\n]*\}/.exec(html);
    ok(!!m, 'the escaper is found');
    if (m) {
      const esc2 = vm.runInNewContext('(' + m[0] + ')');
      ok(esc2('&<>"\'') === '&amp;&lt;&gt;&quot;&#39;', 'esc2 escapes & < > " and the apostrophe (got ' + esc2('&<>"\'') + ')');
    }
    const t = P.runPage('layers/sell-exit/artifact/index.html', { routes: {
      'GET /api/tile-state/reno_estimates': { status: 200, data: { state: { estimates: [{ total: 1000, property: P.PAYLOAD + ' · Unit 2' }] } } },
    } });
    await t.settle();
    const feed = t.$('arv-feed');
    ok(P.count(t.doc, 'img') === 0 && feed.textContent.indexOf('onerror=alert(1)') >= 0, 'a renovation estimate from the server is shown as text');
  }

  section('4. what the server sends stays text (made-up markup in every field)');
  for (const id of ['financials', 'property-file', 'calendar', 'rent-roll']) {
    const t = P.runPage('layers/' + id + '/artifact/index.html', { routes: P.poisonRoutes() });
    await t.settle(40);
    const shown = t.doc.body.textContent.split('onerror=alert(1)').length - 1;
    ok(t.errors.length === 0, id + ' runs: ' + t.errors.join('; '));
    ok(P.count(t.doc, 'img') === 0, id + ': no <img> made from server text');
    ok(shown >= 3, id + ': the server text reached the screen as words (' + shown + ' places)');
  }

  section('5. a refusal (403) is never shown as "nothing here"');
  {
    const no = { status: 403, data: { detail: 'Not allowed for your role.' } };
    const t = P.runPage('layers/rent-roll/artifact/index.html', { routes: { '*': () => no } });
    await t.settle(30);
    const words = P.shownText(t.doc.body);
    ok(/This is not shared with you\. Ask the owner of this account for access\./.test(words), 'Rent Roll: a refused read says it is not shared');
    ok(!/No doors set up/i.test(words), 'Rent Roll: no empty roll under a refusal');
    const g = P.runPage('layers/goals-growth/artifact/index.html', { routes: { '*': () => no } });
    await g.settle(30);
    const gw = P.shownText(g.doc.body);
    ok(/Not allowed/.test(gw), 'Goals: the refusal is said in plain words');
    ok(!/No goals yet/.test(gw) && !/No goal has a target date yet/.test(gw), 'Goals: no "No goals yet" under a refusal');
    const e = P.runPage('layers/goals-growth/artifact/index.html', { routes: { 'GET /api/goals': { status: 200, data: [] }, '*': () => ({ status: 200, data: [] }) } });
    await e.settle(30);
    ok(/No goals yet/.test(P.shownText(e.doc.body)), 'Goals: a real empty list still says "No goals yet"');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
