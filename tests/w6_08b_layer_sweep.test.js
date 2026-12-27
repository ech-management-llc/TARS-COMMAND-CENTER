'use strict';
/* tests/w6_08b_layer_sweep.test.js — the layer sweep over the lasso B tiles and the layer template (W6-08b).
   Plain node, no dependencies.

   1. every static rule in tests/w6_08_sweep_rules.js over every LASSO_B file (the template included); a hit
      prints file:line and fails
   2. a staging board's tiles stop falling back to production:
        - System Requirements' "Domain and web addresses" row names the board config/env.js says it is
          (a staging board shows its own address, not the live one; the live address is only the default)
        - config/env.js run on a developer address with ?env=staging, then shared/fl-api.js in the same window:
          flApi talks to the staging API when staging is set up, and to an address that can never resolve
          when it is not — never to production
   3. iframe messaging: Legal and Entities post only to the board's own origin; a view-config message from
      another site (or another window) changes nothing, from the board it hides the section
   4. Entities cross-links carry the tile id in data-open (no onclick built from data) and still open the tile
   5. what the server sends stays text: Entities, Team & Access, Inbox and Legal against a server whose every
      field is made-up markup; no <img> appears and the words are shown
   6. a refusal (403) is never "nothing here" or "unreachable": Resources
   7. the layer template: env.js first, own-origin messaging with the origin and source check, the shared 403
      words, labeled input, escaped rows

       node tests/w6_08b_layer_sweep.test.js        (exit 1 on any failure)
   Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const R = require('./w6_08_sweep_rules');
const P = require('./w6_08_page_harness');
const { createDocument } = require('./mini_dom');
const H = require('./_html_scan');

let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log('  FAIL: ' + m); } }
function section(t) { console.log(t); }
const ORIGIN = P.ORIGIN;
const ROOT = path.join(__dirname, '..');
const NOT_SHARED = 'This is not shared with you. Ask the owner of this account for access.';
function viewMsg(origin, win, target) {
  return { origin, source: win.parent, data: { type: 'tcc:viewcfg', ops: [{ type: 'remove', target_type: 'section', target }] } };
}
function sectionShown(doc, name) {
  const el = doc.querySelector('[data-view-section="' + name + '"]');
  return !!el && String(el.style.display).trim() !== 'none';
}
// the row's note (the bold words after its purpose), as text
function rowNote(doc, name) {
  const rows = doc.querySelectorAll('.sr-row');
  for (let i = 0; i < rows.length; i++) {
    const nm = rows[i].querySelector('.sr-nm'), b = rows[i].querySelector('.sr-for b');
    if (nm && nm.textContent.indexOf(name) >= 0) return b ? b.textContent : '';
  }
  return null;
}
function rowText(doc, name) {
  const rows = doc.querySelectorAll('.sr-row');
  for (let i = 0; i < rows.length; i++) {
    const nm = rows[i].querySelector('.sr-nm');
    if (nm && nm.textContent.indexOf(name) >= 0) return rows[i].textContent.replace(/\s+/g, ' ');
  }
  return null;
}

(async () => {
  section('1. the static rules over LASSO_B (the template included)');
  {
    const hits = R.scanDirs(R.LASSO_B);
    if (hits.length) console.log(R.report(hits));
    ok(hits.length === 0, hits.length + ' sweep rule hit(s) in the lasso B tiles');
    ok(R.LASSO_B.indexOf('_TEMPLATE') >= 0 && R.LASSO_B.indexOf('payroll') >= 0, 'LASSO_B owns the template and Payroll');
    ok(R.scanDirs(R.LASSO_B).filter((h) => h.rule === 'controls').length === 0, 'every form control in the lasso B tiles has a label');
  }

  section('2. a staging board names itself and talks to staging');
  {
    const STAGING_BOARD = 'board.staging.test';
    const LIVE_BOARD = 'tcc.echmanagement.services';
    const routes = {
      'GET /api/connections/status': { status: 200, data: { tenant_id: null, db: { ok: true }, agent: { checked: true, reachable: true },
        mail_sender: { configured: true, sending_on: false }, switches: {}, host: { plaid_env: 'sandbox', anthropic_key_set: true, mail_key_set: true } } },
      'GET /api/me': { status: 200, data: { is_genesis: true, role: 'genesis' } },
    };
    const st = P.runPage('layers/system-requirements/artifact/index.html', { hostname: STAGING_BOARD, env: { name: 'staging', boardHost: STAGING_BOARD }, routes });
    await st.settle(30);
    const row = rowNote(st.doc, 'Domain and web addresses') || '';
    ok(st.errors.length === 0, 'System Requirements runs: ' + st.errors.join('; '));
    const hostsIn = (t) => H.hostTokens(t);   // host names compared whole, never by substring
    ok(/this page loaded from/.test(row) && hostsIn(row).includes(STAGING_BOARD), 'on a staging board the live row names the staging address: ' + row);
    ok(!hostsIn(row).includes(LIVE_BOARD), 'and never the live board\'s address');
    const live = P.runPage('layers/system-requirements/artifact/index.html', { hostname: LIVE_BOARD, routes });
    await live.settle(30);
    const liveRow = rowNote(live.doc, 'Domain and web addresses') || '';
    ok(/this page loaded from/.test(liveRow) && hostsIn(liveRow).includes(LIVE_BOARD), 'with no FL_ENV the live board is the default');
    const other = P.runPage('layers/system-requirements/artifact/index.html', { hostname: STAGING_BOARD, routes });
    await other.settle(30);
    ok(/can't check this from here/.test(rowText(other.doc, 'Domain and web addresses') || ''), 'a page that is not the board config/env.js names is not called live');
  }
  {
    const ENV_SRC = fs.readFileSync(path.join(ROOT, 'config', 'env.js'), 'utf8');
    const API_SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-api.js'), 'utf8');
    const STAGING_VALUES = /staging: \{\r?\n      supabaseUrl: '[^']*',\r?\n      anon: '[^']*',/;
    const withStaging = (url, anon) => (STAGING_VALUES.test(ENV_SRC)
      ? ENV_SRC.replace(STAGING_VALUES, "staging: {\n      supabaseUrl: '" + url + "',\n      anon: '" + anon + "',") : null);
    const FILLED = withStaging('https://made-up-staging-ref.supabase.co', 'sb_publishable_made_up_staging_key');
    ok(FILLED !== null, 'the staging placeholders are where the owner fills them');
    function store() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => Array.from(m.keys())[i] || null, get length() { return m.size; } }; }
    function boot(src) {
      const win = { location: { hostname: 'localhost', host: 'localhost:3000', search: '?env=staging', href: 'http://localhost:3000/?env=staging' },
        sessionStorage: store(), localStorage: store(), document: createDocument('<div></div>'), console: { warn() {}, log() {}, error() {} },
        addEventListener() {} };
      win.window = win;
      vm.createContext(win);
      vm.runInContext(src, win, { filename: 'config/env.js' });
      vm.runInContext(API_SRC, win, { filename: 'shared/fl-api.js' });
      return win;
    }
    const prodHost = (u) => { try { return H.hostIsOrUnder(new URL(u).hostname, 'foundationlayerhq.com'); } catch (e) { return false; } };
    if (FILLED) {
      const w = boot(FILLED);
      ok(w.FL_ENV.name === 'staging' && w.flApi.base === 'https://foundation-layer-staging.fly.dev', 'env.js then fl-api.js: flApi talks to the staging API (' + w.flApi.base + ')');
      ok(!prodHost(w.flApi.base), 'not to production');
    }
    // a developer machine: the real env.js on localhost:3000 names the page itself as the board, and the
    // domain row must still not call it a working domain (with ?env=local and with ?env=staging)
    for (const q of ['?env=local', '?env=staging']) {
      const w = { location: { hostname: 'localhost', host: 'localhost:3000', search: q, href: 'http://localhost:3000/' + q },
        sessionStorage: store(), localStorage: store(), document: createDocument('<div></div>'), console: { warn() {}, log() {}, error() {} },
        addEventListener() {} };
      w.window = w; vm.createContext(w);
      vm.runInContext(ENV_SRC, w, { filename: 'config/env.js' });
      const env = { name: w.FL_ENV.name, boardHost: w.FL_ENV.boardHost };
      ok(env.boardHost === 'localhost:3000', 'env.js ' + q + ' on a developer machine names localhost:3000 as the board (' + env.boardHost + ')');
      const routes2 = { 'GET /api/connections/status': { status: 200, data: { db: { ok: true }, agent: { checked: true, reachable: true }, switches: {}, host: {} } },
        'GET /api/me': { status: 200, data: { is_genesis: true, role: 'genesis' } } };
      const dev = P.runPage('layers/system-requirements/artifact/index.html', { hostname: 'localhost', host: 'localhost:3000', env, routes: routes2 });
      await dev.settle(30);
      const devRow = rowText(dev.doc, 'Domain and web addresses') || '';
      ok(dev.errors.length === 0 && /can't check this from here/.test(devRow) && !/this page loaded from/.test(devRow), 'System Requirements ' + q + ' on localhost:3000 does not call a developer machine a working domain: ' + devRow);
    }
    const blank = boot(withStaging('', '') || '');
    ok(new URL(blank.flApi.base).hostname.endsWith('.invalid') && !prodHost(blank.flApi.base), 'a staging copy that is not set up: flApi points at an address that cannot resolve, never production (' + blank.flApi.base + ')');
  }

  section('3. iframe messaging: own origin only');
  for (const [id, sec] of [['legal', 'disclaimer'], ['entities', 'kpis']]) {
    const t = P.runPage('layers/' + id + '/artifact/index.html', { routes: P.poisonRoutes() });
    await t.settle(30);
    ok(t.errors.length === 0, id + ' runs: ' + t.errors.join('; '));
    t.win.flOpen('calendar');
    ok(t.posts.length >= 2 && t.posts.every((p) => p.origin === ORIGIN), id + ': every post goes to ' + ORIGIN + ' (got ' + t.posts.map((p) => p.origin).join(', ') + ')');
    ok(sectionShown(t.doc, sec), id + ': the "' + sec + '" section starts shown');
    t.dispatch('message', viewMsg('https://evil.test', t.win, sec));
    ok(sectionShown(t.doc, sec), id + ': a view-config message from another site leaves it shown');
    t.dispatch('message', { origin: ORIGIN, source: { postMessage() {} }, data: viewMsg(ORIGIN, t.win, sec).data });
    ok(sectionShown(t.doc, sec), id + ': from the right origin but another window, still shown');
    t.dispatch('message', viewMsg(ORIGIN, t.win, sec));
    ok(!sectionShown(t.doc, sec), id + ': the same message from the board hides it');
    // a target that would break out of the selector and hide the section is skipped whole
    t.dispatch('message', viewMsg(ORIGIN, t.win, 'zzz"],[data-view-section="' + sec));
    ok(t.errors.length === 0 && sectionShown(t.doc, sec), id + ': a target that breaks out of the selector cannot hide "' + sec + '"');
  }

  // the other tiles that build the selector into a variable first: the target check still holds
  for (const [id, sec] of [['compliance', 'permits'], ['sign', 'file-signed']]) {
    const t = P.runPage('layers/' + id + '/artifact/index.html', { routes: P.poisonRoutes() });
    await t.settle(30);
    ok(t.errors.length === 0, id + ' runs: ' + t.errors.join('; '));
    ok(sectionShown(t.doc, sec), id + ': the "' + sec + '" section starts shown');
    t.dispatch('message', viewMsg('https://evil.test', t.win, sec));
    ok(sectionShown(t.doc, sec), id + ': a view-config message from another site leaves it shown');
    t.dispatch('message', viewMsg(ORIGIN, t.win, 'zzz"],[data-view-section="' + sec));
    ok(t.errors.length === 0 && sectionShown(t.doc, sec), id + ': a target that breaks out of the selector cannot hide "' + sec + '"');
    t.dispatch('message', viewMsg(ORIGIN, t.win, sec));
    ok(!sectionShown(t.doc, sec), id + ': the board can hide it');
  }

  section('4. Entities cross-links: the id rides in data-open');
  {
    const ents = [{ id: 'e1', code: 'RIVER_A', name: 'Rivergate A LLC', legal_type: 'LLC', active: true, parent_entity_id: null }];
    const t = P.runPage('layers/entities/artifact/index.html', { routes: {
      'GET /api/entities': { status: 200, data: ents }, 'GET /api/team': { status: 200, data: { role: 'owner', members: [] } },
      '*': () => ({ status: 200, data: [] }) } });
    await t.settle(30);
    const xrefs = Array.from(t.doc.querySelectorAll('button.xref[data-open]'));
    ok(xrefs.length >= 1, 'the company card draws its cross-links (' + xrefs.length + ')');
    ok(xrefs.every((b) => !b.hasAttribute('onclick')), 'no cross-link carries an onclick');
    const fin = xrefs.find((b) => b.getAttribute('data-open') === 'financials');
    const before = t.posts.length;
    if (fin) fin.click();
    const opened = t.posts.slice(before).filter((p) => p.msg.type === 'tcc:open-layer');
    ok(!!fin && opened.length === 1 && opened[0].msg.layer === 'financials' && opened[0].origin === ORIGIN, 'clicking one asks the board to open that tile, at the board\'s origin');
  }

  section('5. what the server sends stays text (made-up markup in every field)');
  for (const id of ['entities', 'team-access', 'inbox', 'legal']) {
    const t = P.runPage('layers/' + id + '/artifact/index.html', { routes: P.poisonRoutes() });
    await t.settle(40);
    const shown = t.doc.body.textContent.split('onerror=alert(1)').length - 1;
    ok(t.errors.length === 0, id + ' runs: ' + t.errors.join('; '));
    ok(P.count(t.doc, 'img') === 0, id + ': no <img> made from server text');
    ok(shown >= 3, id + ': the server text reached the screen as words (' + shown + ' places)');
  }

  section('6. a refusal (403) is never "nothing here" or "unreachable"');
  {
    const t = P.runPage('layers/resources/artifact/index.html', { routes: { '*': () => ({ status: 403, data: { detail: 'no' } }) } });
    await t.settle(20);
    const words = P.shownText(t.doc.body);
    ok(words.indexOf(NOT_SHARED) >= 0, 'Resources: a refused check says it is not shared');
    ok(!/reach the server/.test(words), 'Resources: and does not blame the connection');
  }

  section('7. the layer template');
  {
    const html = P.read('layers/_TEMPLATE/artifact/index.html');
    ok(R.RULES.scanEnvInclude('layers/_TEMPLATE/artifact/index.html', html).length === 0, 'the template loads config/env.js first');
    const refused = P.runPage('layers/_TEMPLATE/artifact/index.html', { routes: { 'GET /api/my-layer': { status: 403, data: { detail: 'no' } } } });
    await refused.settle();
    ok(refused.errors.length === 0, 'the template runs: ' + refused.errors.join('; '));
    ok(refused.$('my-state').textContent === NOT_SHARED, 'a 403 shows the shared not-shared words');
    const empty = P.runPage('layers/_TEMPLATE/artifact/index.html', { routes: { 'GET /api/my-layer': { status: 200, data: [] } } });
    await empty.settle();
    ok(empty.$('my-state').textContent === 'Nothing here yet.', 'a real empty list says so');
    const poisoned = P.runPage('layers/_TEMPLATE/artifact/index.html', { routes: { 'GET /api/my-layer': { status: 200, data: [{ id: P.PAYLOAD, name: P.PAYLOAD, value: P.PAYLOAD }] } } });
    await poisoned.settle();
    ok(P.count(poisoned.doc, 'img') === 0 && poisoned.$('my-rows').textContent.indexOf('onerror=alert(1)') >= 0, 'rows are escaped');
    ok(poisoned.posts.length >= 1 && poisoned.posts.every((p) => p.origin === ORIGIN), 'the template posts only to the board\'s origin');
    poisoned.doc.querySelector('[data-open="calendar"]').click();
    ok(poisoned.posts.some((p) => p.msg.type === 'tcc:open-layer' && p.msg.layer === 'calendar'), 'its data-open link opens the tile');
    poisoned.dispatch('message', viewMsg('https://evil.test', poisoned.win, 'example'));
    ok(sectionShown(poisoned.doc, 'example'), 'another site cannot hide a template section');
    poisoned.dispatch('message', viewMsg(ORIGIN, poisoned.win, 'example'));
    ok(!sectionShown(poisoned.doc, 'example'), 'the board can');
    const lbl = poisoned.doc.querySelector('label[for="my-name"]');
    ok(!!lbl && !!poisoned.$('my-name'), 'the template input has a label');
    const readme = P.read('layers/_TEMPLATE/README.md');
    ok(/## New layer checklist/.test(readme) && ['inventory', 'env-include', 'hosts', 'escaper', 'inline-handler', 'messaging', 'copy', 'frozen', 'controls', 'storage']
      .every((r) => readme.indexOf('`' + r + '`') >= 0), 'the README checklist names every sweep rule');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
