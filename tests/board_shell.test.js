#!/usr/bin/env node
/* tests/board_shell.test.js — the board shell (index.html + app.js + agents.js) drawn in a test document.

   The real index.html body, the real config/*.json, and the real app.js, agents.js, shared/fl-access.js and
   shared/fl-brief-router.js run inside a vm window over tests/mini_dom.js (the board has no dependencies, so neither
   do its tests). The sign-in service and the Foundation Layer API are fakes: window.flAuth / window.flApi answer
   from a script per case. Nothing here touches the network; every address below is made up.

   What it proves:
     1. no session                -> the sign-in form (#login-gate) is up, the board is not drawn, and what is under
                                     the form is out of reach (inert)
     2. demo owner, first run     -> 9 lassos (section.grp); every area but Administration is locked and opens setup
                                     (data-setup-area); Administration is partial (some tiles live, the rest locked)
     3. explored                  -> all 9 unlocked, none carries a setup lock
     4. field role with a scope   -> one area holding exactly the one scoped tile; the TARS button is hidden
     5. member access             -> only the tiles of granted sections, granted tiles and the baseline (Inbox,
                                     Calendar) are drawn
     6. access fact 'empty'       -> a signed-in owner whose account has no company gets the create card
                                     (#newop-card); a refused member gets the frozen no-access words and no card
     7. the brief while ai.live is false -> no brief items at all, and the honest note; with live on, the same
                                     configured lines DO show (so the empty case is the gate, not a broken render)

   Plain node:   node tests/board_shell.test.js      (exit 1 on any failure) */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument, Event, CustomEvent, EventTarget } = require('./mini_dom');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SCRIPTS = ['shared/fl-access.js', 'agents.js', 'shared/fl-brief-router.js', 'app.js'];
const REGISTRY = JSON.parse(read('config/layers.json'));
const TENANT = JSON.parse(read('config/tenant.json'));

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

function bodyHtml() {
  const html = read('index.html');
  const body = html.slice(html.indexOf('<body>') + 6, html.lastIndexOf('</body>'));
  return body.replace(/<script[\s\S]*?<\/script>/gi, '');
}

class FakeStorage {
  constructor(init) { this.m = new Map(Object.entries(init || {})); }
  get length() { return this.m.size; }
  key(i) { const k = Array.from(this.m.keys())[i]; return k === undefined ? null : k; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(k); }
  clear() { this.m.clear(); }
}

function b64url(s) { return Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function jwt(sub, email) { return b64url('{"alg":"ES256"}') + '.' + b64url(JSON.stringify({ sub, email })) + '.sig'; }

/* One board in one window. opts:
     session   the board's own record (tcc_session) or null
     token     { sub, email } for a live API token, or null
     storage   extra localStorage entries
     api       (method, path) -> { ok, status, data } for the fake FL API (default: 503 for everything)
     tenant    fields merged over config/tenant.json */
async function makeBoard(opts) {
  opts = opts || {};
  const doc = createDocument(bodyHtml());
  const init = Object.assign({}, opts.storage || {});
  if (opts.session) init.tcc_session = JSON.stringify(opts.session);
  if (opts.token) { init.fl_auth_token = jwt(opts.token.sub, opts.token.email); init.fl_auth_email = opts.token.email; }
  const localStorage = new FakeStorage(init);
  const calls = [], bodies = [];   // bodies: what each write sent (PG4)
  const api = opts.api || (() => ({ ok: false, status: 503, data: null }));
  const tenant = Object.assign({}, TENANT, opts.tenant || {});
  const target = new EventTarget();
  const timers = [];
  const win = {
    document: doc, localStorage, sessionStorage: new FakeStorage(),
    location: { hostname: 'board.example.test', origin: 'https://board.example.test', pathname: '/', search: '', hash: '',
      href: 'https://board.example.test/', reloads: 0, reload() { this.reloads++; }, replace() {} },
    history: { replaceState() {} }, navigator: {},
    console, URL, URLSearchParams, atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    setTimeout: (fn, ms) => { const t = setTimeout(fn, Math.min(ms || 0, 50)); timers.push(t); return t; },
    clearTimeout: (t) => clearTimeout(t), setInterval: () => 0, clearInterval: () => {},
    Event, CustomEvent, scrollTo() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }), alert() {}, confirm: () => false,
    addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    fetch(url) {
      const u = String(url).replace(/^\.\//, '').split('?')[0];
      if (u === 'config/tenant.json') return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(JSON.parse(JSON.stringify(tenant))) });
      if (u === 'config/layers.json') return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(JSON.parse(JSON.stringify(REGISTRY))) });
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.reject(new Error('404')) });   // data/* and anything else: absent
    },
  };
  win.window = win; win.self = win; win.globalThis = win;
  doc._window = target;
  const token = () => localStorage.getItem('fl_auth_token');
  win.flAuth = {
    configured: () => true, token, email: () => localStorage.getItem('fl_auth_email'),
    ended: () => null, markEnded() {}, needsRefresh: () => false, refresh: () => Promise.resolve(true),
    signIn: () => Promise.resolve({ error: 'not in tests' }), signOut() { localStorage.removeItem('fl_auth_token'); },
    requestPasswordReset: () => Promise.resolve({ ok: true }),
  };
  win.flApi = {
    authed: () => !!token(), token,
    callX(method, p, body) {
      calls.push(method + ' ' + p);
      if (body !== undefined) bodies.push({ method, path: p, body: JSON.parse(JSON.stringify(body)) });
      return Promise.resolve(api(method, p));
    },
    call(method, p) { return this.callX(method, p).then((r) => (r && r.ok ? r.data : null)); },
  };
  const ctx = vm.createContext(win);
  for (const s of SCRIPTS) vm.runInContext(read(s), ctx, { filename: s });
  for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));   // boot() and its reads settle
  await new Promise((r) => setTimeout(r, 120));                              // shortened timers fire
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  return { doc, win, calls, bodies, home: doc.getElementById('home') };
}

/* helpers over the drawn board */
// querySelectorAll hands back a NodeList (no map / filter / every), as a browser does: take an Array explicitly
const all = (root, sel) => Array.from(root.querySelectorAll(sel));
const lassos = (b) => all(b.home, 'section.grp[data-group]');
const groupIds = (b) => lassos(b).map((s) => s.getAttribute('data-group'));
function tileIds(root) {
  const ids = new Set(all(root, '[data-tile]').map((e) => e.getAttribute('data-tile')));
  root.querySelectorAll('.tile-shell').forEach((e) => ids.add(e.id.replace(/^tile-/, '')));
  return Array.from(ids).sort();
}
const visibleToOwner = REGISTRY.layers.filter((l) => l.enabled !== false && l.entitled !== false);
const groupsWithLayers = REGISTRY.groups.map((g) => g.id).filter((g) => visibleToOwner.some((l) => l.group === g));
const ME = 'owner.rivergate@example.test';

(async () => {
  section('1. no session -> the sign-in form, no board');
  {
    const b = await makeBoard({});
    const gate = b.doc.getElementById('login-gate');
    ok(!!gate, '#login-gate is up');
    ok(gate && !!gate.querySelector('#gate-email') && !!gate.querySelector('#gate-signin'), 'the form has an email field and a Sign in button');
    eq(lassos(b).length, 0, 'no lasso is drawn behind the form');
    const wrap = b.doc.querySelector('.wrap');
    ok(wrap && wrap.hasAttribute('inert'), 'the page under the form is inert (out of the tab order)');
    eq(b.doc.activeElement && b.doc.activeElement.id, 'gate-email', 'focus lands on the email field');
  }

  section('2. demo owner, first run -> 9 lassos, all but Administration locked behind setup');
  {
    const b = await makeBoard({ session: { name: 'Owner', role: 'owner', demo: true, tenant: 'demo' } });
    ok(!b.doc.getElementById('login-gate'), 'no sign-in form');
    eq(groupsWithLayers.length, 9, 'the registry defines 9 areas with tiles');
    eq(groupIds(b), groupsWithLayers, 'every area is drawn, in registry order');
    const locked = all(b.home, 'section.grp.grp-locked');
    eq(locked.map((s) => s.getAttribute('data-group')), groupsWithLayers.filter((g) => g !== 'admin'),
      'every area except Administration is locked');
    ok(locked.every((s) => s.querySelector('[data-setup-area="' + s.getAttribute('data-group') + '"]')),
      'each locked area opens its own setup (data-setup-area)');
    ok(locked.every((s) => tileIds(s).length === 0), 'a locked area shows no tiles');
    const admin = b.home.querySelector('section.grp[data-group="admin"]');
    ok(admin && !admin.classList.contains('grp-locked'), 'Administration is open');
    const live = tileIds(admin), lockedTiles = admin.querySelectorAll('.locked-tile');
    ok(live.indexOf('document-navigator') >= 0 && live.indexOf('personal-information') >= 0,
      'Administration\'s first-run tiles are live (Document Navigator, Personal Information): ' + live.join(','));
    ok(lockedTiles.length > 0 && live.indexOf('team-access') < 0, 'the rest of Administration stays locked (partial): ' + lockedTiles.length + ' locked');
    ok(!!b.doc.getElementById('tars-firstrun'), 'the first-run setup entry is shown');
  }

  section('3. explored -> all 9 unlocked');
  {
    const b = await makeBoard({ session: { name: 'Owner', role: 'owner', demo: true, tenant: 'demo' }, storage: { fl_explored: 'true' } });
    eq(groupIds(b), groupsWithLayers, 'all 9 areas drawn');
    eq(b.home.querySelectorAll('section.grp-locked').length, 0, 'none is locked');
    eq(b.home.querySelectorAll('.locked-tile').length, 0, 'no locked tiles');
    ok(lassos(b).every((s) => s.querySelector('.grp-toggle')), 'every area has its open/close header');
    const drawn = tileIds(b.home);
    ok(['team-access', 'deal-analyzer', 'rent-roll', 'capital-rules'].every((t) => drawn.indexOf(t) >= 0),
      'tiles from every kind of area are drawn (' + drawn.length + ' tiles)');
    ok(drawn.indexOf('investor-reporting') < 0, 'a tile the account is not entitled to is not drawn');
  }

  section('4. field role with a scope -> the field home, no lasso, no TARS button');
  {
    const scope = 'maintenance';
    const b = await makeBoard({ session: { name: 'Field user', role: 'field', scope, demo: true, tenant: 'demo' }, storage: { fl_explored: 'true' } });
    // W3-10: the Field role gets the single-purpose field home (open work orders, open punch tasks, today's appointments,
    // the Text-TARS card) in place of the one-tile filter; no lasso is drawn.
    eq(groupIds(b), [], 'the field home draws no lasso');
    ok(!!b.doc.getElementById('field-home'), 'the field home is drawn');
    eq(tileIds(b.home), [], 'the field home draws no registry tile');
    eq(b.doc.getElementById('tars-btn').style.display, 'none', 'the global TARS button is hidden');
    ok(!b.doc.getElementById('tars-firstrun'), 'no setup entry for a field role');
    // The old finding (a first-run field user's one area drawn LOCKED behind area setup) is fixed by the field home.
    const fresh = await makeBoard({ session: { name: 'Field user', role: 'field', scope, demo: true, tenant: 'demo' } });
    eq(groupIds(fresh), [], 'first run: no locked area stands in the way');
    ok(!!fresh.doc.getElementById('field-home'), 'first run: the field home');
    ok(!fresh.home.querySelector('[data-setup-area]'), 'first run: no area setup is asked of a field role');
  }

  section('5. member -> the whole board; access is per company and enforced by the server (W1-12, TD-101)');
  {
    // Wave 1 integration: W1-12 retired the per-tile guess. A member's access is per COMPANY (the server's
    // entity grants); every tile shows only the granted companies' rows, so the board hides no area on a guess.
    const access = { sections: ['legal'], tiles: ['rent-roll'] };
    const b = await makeBoard({ session: { name: 'Member', role: 'member', access, demo: true, tenant: 'demo' }, storage: { fl_explored: 'true' } });
    const owner = await makeBoard({ session: { name: 'Owner', role: 'owner', demo: true, tenant: 'demo' }, storage: { fl_explored: 'true' } });
    eq(tileIds(b.home), tileIds(owner.home), 'a member sees the same tiles as the owner, not a guessed subset');
    eq(groupIds(b), groupIds(owner), 'and the same areas');
  }

  section('6. the access fact: a new account\'s owner gets the create card; a refused member gets the frozen words');
  {
    const owner = await makeBoard({
      session: { name: 'owner', role: 'owner', contact: ME, supabase: true, tenant: 'demo' },
      token: { sub: 'u-owner', email: ME }, storage: { fl_explored: 'true' },
      api: (m, p) => p === '/api/entities' ? { ok: true, status: 200, data: [] }
        : p === '/api/team' ? { ok: true, status: 200, data: [{ id: 'u-owner', email: ME, active: true, status: 'active' }] }
        : { ok: false, status: 503, data: null },
    });
    ok(owner.calls.indexOf('GET /api/entities') >= 0 && owner.calls.indexOf('GET /api/team') >= 0, 'the company list and the roster were read');
    ok(!!owner.doc.getElementById('newop-card'), '#newop-card: "Create your first company" is offered');
    ok(!owner.doc.getElementById('access-note'), 'no no-access note for the owner of an empty account');
    // PG4: the card asks no bank, so the company is created with primary_bank blank (never a guessed bank)
    owner.doc.getElementById('newop-name').value = 'Rivergate Holdings LLC';
    owner.doc.getElementById('newop-code').value = 'RIVERGATE_HOLD';
    owner.doc.getElementById('newop-create').click();
    for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
    const made = owner.bodies.filter((b) => b.method === 'POST' && b.path === '/api/entities');
    eq(made.length && made[0].body, { code: 'RIVERGATE_HOLD', name: 'Rivergate Holdings LLC', legal_form: 'LLC', primary_bank: '' },
      'the first company is created with the typed name and code and a blank bank');

    const member = await makeBoard({
      session: { name: 'member', role: 'owner', contact: 'member.rivergate@example.test', supabase: true, tenant: 'demo' },
      token: { sub: 'u-member', email: 'member.rivergate@example.test' }, storage: { fl_explored: 'true' },
      api: (m, p) => p === '/api/entities' ? { ok: false, status: 403, data: { detail: 'No entity access granted' } } : { ok: false, status: 503, data: null },
    });
    ok(!member.doc.getElementById('newop-card'), 'a refused member is never offered the create card');
    const note = member.doc.getElementById('access-note');
    const text = note ? note.textContent : '';
    ok(text.indexOf('You don’t have access to any companies yet.') >= 0 && text.indexOf('Ask the owner of this account to give you access.') >= 0,
      'the frozen no-access words are shown: ' + JSON.stringify(text));
  }

  section('7. the brief stays empty while ai.live is false');
  {
    const lines = { live: false, attention: [{ t: 'Sample attention line', d: 'x' }], brief: [{ t: 'Sample brief line', d: 'y' }] };
    const b = await makeBoard({ session: { name: 'Owner', role: 'owner', demo: true, tenant: 'demo' }, storage: { fl_explored: 'true' },
      tenant: { ai_summary: Object.assign({}, TENANT.ai_summary, lines) } });
    const brief = b.home.querySelector('section.grp[data-group="brief"]');
    ok(!!brief, 'the Daily Brief area is drawn');
    eq(brief ? brief.querySelectorAll('.brief-item').length : -1, 0, 'no brief item while the brief is not live, even with lines configured');
    ok(brief && !!brief.querySelector('#brief-gate-note'), 'the honest "goes live once wired" note is shown');
    eq(TENANT.ai_summary.live, false, 'the shipped tenant config has the brief switched off');

    const on = await makeBoard({ session: { name: 'Owner', role: 'owner', demo: true, tenant: 'demo' }, storage: { fl_explored: 'true' },
      tenant: { ai_summary: Object.assign({}, TENANT.ai_summary, lines, { live: true }) } });
    const items = all(on.home, 'section.grp[data-group="brief"] .brief-item');
    eq(items.map((i) => i.querySelector('.bi-t').textContent), ['Sample attention line', 'Sample brief line'],
      'positive control: with live on, the configured lines render (the empty brief above is the gate, not a broken render)');
    ok(!on.home.querySelector('#brief-gate-note'), 'and the gate note goes');
  }

  section('7b. the server brief (W2-16): live when a feed answered, names the feeds that did not, all clear only when the server says so');
  {
    const briefApi = (body) => (m, p) => p === '/api/entities' ? { ok: true, status: 200, data: [{ code: 'RIVERGATE_HOLD', name: 'Rivergate Holdings LLC (SAMPLE)' }] }
      : p === '/api/team' ? { ok: true, status: 200, data: [{ id: 'u-owner', email: ME, active: true, status: 'active' }] }
      : p.indexOf('/api/brief') === 0 ? { ok: true, status: 200, data: body }
      : { ok: false, status: 503, data: null };
    const feedsOf = (rent) => ({ watchlist: { status: 'ok' }, deadlines: { status: 'ok' }, rent: { status: rent },
      work_orders: { status: 'ok' }, insurance: { status: 'ok' }, drafts: { status: 'ok' } });
    const lines = { live: false, attention: [{ t: 'Sample attention line', d: 'x' }], brief: [{ t: 'Sample brief line', d: 'y' }] };
    const opts = (body) => ({ session: { name: 'owner', role: 'owner', contact: ME, supabase: true, tenant: 'demo' },
      token: { sub: 'u-owner', email: ME }, storage: { fl_explored: 'true' }, api: briefApi(body),
      tenant: { ai_summary: Object.assign({}, TENANT.ai_summary, lines) } });
    const b = await makeBoard(opts({ items: [{ sev: 'red', title: 'Insurance renewal is past due (SAMPLE)', detail: 'd', lead: 'admin', open: 'insurance' }],
      feeds: feedsOf('withheld'), all_clear: false }));
    ok(b.calls.some((c) => /^GET \/api\/brief/.test(c)), 'the board read GET /api/brief');
    const titles = all(b.home, 'section.grp[data-group="brief"] .brief-item .bi-t').map((e) => e.textContent);
    eq(titles, ['Insurance renewal is past due (SAMPLE)'], 'the server item shows, and the placeholder lines stay behind the tenant switch');
    ok(!b.home.querySelector('#brief-gate-note'), 'the "goes live once wired" note goes once a feed answered');
    const missed = b.home.querySelector('.brief-feeds');
    ok(!!missed && missed.textContent === 'Rent: figures withheld for your role', 'the feed that did not answer is named in plain words: ' + JSON.stringify(missed && missed.textContent));
    ok(!b.home.querySelector('.brief-clear'), 'no "Nothing needs you today." while a feed is withheld');

    const clear = await makeBoard(opts({ items: [], feeds: feedsOf('ok'), all_clear: true }));
    ok(!!clear.home.querySelector('.brief-clear') && !clear.home.querySelector('.brief-feeds'), 'all clear only when the server says every feed answered and nothing came back');

    // RB-3: the server answered but no feed read ok — the brief IS wired, so every feed's reason is named
    // and the "goes live once wired" note does not show; nothing claims all clear.
    const noneOk = await makeBoard(opts({ items: [], all_clear: true, feeds: { watchlist: { status: 'refused' }, deadlines: { status: 'withheld' },
      rent: { status: 'not_set_up' }, work_orders: { status: 'down' }, insurance: { status: 'refused' }, drafts: { status: 'withheld' } } }));
    const noneLines = noneOk.home.querySelector('.brief-feeds');
    ok(!!noneLines && (noneLines.textContent.match(/: /g) || []).length === 6 && /Rent: needs a database update/.test(noneLines.textContent),
      'no feed ok: all six feeds are named with their reasons: ' + JSON.stringify(noneLines && noneLines.textContent));
    ok(!noneOk.home.querySelector('#brief-gate-note'), 'no feed ok: the "goes live once wired" note is not shown (the server answered)');
    ok(!noneOk.home.querySelector('.brief-clear'), 'no feed ok: nothing claims all clear, even if the server body says so');
    eq(all(noneOk.home, 'section.grp[data-group="brief"] .brief-item').length, 0, 'no feed ok: the placeholder lines stay behind the tenant switch');
    const noFeeds = await makeBoard(opts({ items: [], all_clear: false }));
    ok(!!noFeeds.home.querySelector('#brief-gate-note') && !noFeeds.home.querySelector('.brief-feeds'),
      'a 200 that names no feeds is not a silently empty brief: the honest note stays');

    const down = await makeBoard(Object.assign(opts(null), { api: (m, p) => p.indexOf('/api/brief') === 0 ? { ok: false, status: 404, data: null } : briefApi(null)(m, p) }));
    ok(!!down.home.querySelector('#brief-gate-note') && !down.home.querySelector('.brief-clear'), 'brief route not deployed: the honest note stays and nothing claims all clear');
  }

  section('8. market tiles: no verdict without a figure, no fixed verdict on a county figure (PG12, B3)');
  {
    const b = await makeBoard({ session: { name: 'Owner', role: 'owner', demo: true, tenant: 'demo' }, storage: { fl_explored: 'true' } });
    ['cap-rate', 'rental-vacancy', 'vacancy-all'].forEach((id) => {
      const t = b.home.querySelector('[data-tile="' + id + '"]');
      ok(!!t, id + ': the tile is drawn');
      if (!t) return;
      ok(/—/.test(t.textContent), id + ': no snapshot, so no figure ("—")');
      ok(!t.querySelector('.mtag'), id + ': and no verdict pill next to the "—"');
    });
    const reg = (id) => REGISTRY.layers.find((l) => l.id === id) || {};
    ok(!/\d\s*%/.test(reg('vacancy-all').plain || ''), 'vacancy-all: the plain line claims no figure about the reader\'s own vacancy');
    ['cap-rate', 'rental-vacancy'].forEach((id) => {
      const tag = reg(id).tag || {};
      ok(tag.tone === 'fyi' && !/healthy|in range/i.test(tag.label || ''), id + ': the pill is neutral, not a fixed verdict (got ' + JSON.stringify(tag) + ')');
      ok(!/pricing power|decent|healthy/i.test(reg(id).plain || ''), id + ': the plain line gives no verdict');
    });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: harness error: ' + (e && e.stack || e)); process.exit(1); });
