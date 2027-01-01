#!/usr/bin/env node
/* tests/team_access.test.js — the Team & Access screen, run (not grepped), in the repo's own test DOM.

   Plain node, no dependencies, no network:   node tests/team_access.test.js     (exit 1 on any failure)

   The tile's inline script is lifted out of layers/team-access/artifact/index.html and run in a vm context over
   tests/mini_dom.js (the board's dependency-free document: real parsing, selectors, bubbling clicks, and a
   disabled button that ignores click() as a browser does). The shared helpers (flApi, flAuth, flTeam,
   flEntities) are fakes whose answers the test releases on demand, and the clock (setTimeout +
   performance.now) is a fake the test advances — so every race below is deterministic. Made-up data only
   (the fictitious "Rivergate" set).

   TD-259 (closed 2026-11-28 in TCC PR #29 on a jsdom click harness that was never committed) — its guards:
     1. Double-click on Revoke (round 2): the second click lands on the button that replaced Revoke ("Grant
        edit") — it must find it disabled. A MUTANT with the quiet window at 0 must grant edit (the test can
        fail).
     2. RV5-A-1: a write's re-read made stale by a newer read (Add person) must not give the controls back
        until the NEWEST read has landed. Mutant (stale read resolves at once) must release early.
     3. RV5-A-2: Remove's roster re-read made stale by Add person's must wait for the newer one. Mutant must
        release early.
     4. R5B-3: a Refresh answered 5xx after the session ended leaves the sign-in card up.
     5. R5B-1: a change still out when the session ends, then REFUSED, repaints the sign-in card with the
        answer (not "may or may not have been applied").
   W2-31 (owners name people; members see their own access):
     6. A member (roster 403) gets "What you can see" from GET /api/team/me: companies, levels, clearances;
        with no companies, the frozen no-access wording exactly; an older server (405) said plainly.
     7. Rename from the Manage card: PATCH with the cleaned name, roster re-read, the name shown — escaped.
     8. Add person with a name: the name rides the invite; the link to send is shown (no invitation email yet).
     9. Plain words: no "HTTP 4xx", no API paths, no "genesis"/"tenant" on the screen.
   Fix round 1 (review findings):
    10. C-2: the server's refusals reach the page as plain sentences — a rename answered 404, an invite answered
        422 (pydantic), a grant answered 403/409 — never "tenant", "genesis", "Value error" or field names. A
        MUTANT with the mapping emptied must leak them (the test can fail).
    11. C-1: the banner claims every change is in the history only when the history covers TEAM_RENAME.
    12. C-3: a granted code whose company could not be found (active null) is not shown as accessible. */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'layers', 'team-access', 'artifact', 'index.html'), 'utf8');
const BODY = HTML.slice(HTML.indexOf('<body>') + 6, HTML.indexOf('<script', HTML.indexOf('<body>')));
const SCRIPT = (() => {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m, last = null;
  while ((m = re.exec(HTML))) last = m[1];
  if (!last || last.indexOf('flTeam') < 0) throw new Error('no inline tile script found');
  return last;
})();

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function section(t) { console.log(t); }

const OWNER = '00000000-0000-4000-8000-0000000000a1';
const MEMBER = '00000000-0000-4000-8000-0000000000a2';
const clone = (x) => JSON.parse(JSON.stringify(x));
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };

/* ── one fresh screen per scenario: fake server, fake clock, the tile's own script ── */
function mount(opts) {
  opts = opts || {};
  const S = {
    signedIn: true,
    roster: [
      { id: OWNER, email: 'owner@rivergate.test', full_name: 'Olive Owner', role: 'owner', status: 'active', active: true },
      { id: MEMBER, email: 'member@rivergate.test', full_name: null, role: 'user', status: 'active', active: true },
    ],
    access: {
      [OWNER]: { entities: [{ code: 'RIV_A', level: 'edit' }], caps: [], implicit: true },
      [MEMBER]: { entities: [{ code: 'RIV_A', level: 'view' }], caps: [], implicit: false },
    },
    companies: [{ code: 'RIV_A', name: 'Rivergate Holdings LLC' }, { code: 'RIV_B', name: 'Rivergate Rentals LLC' }],
    rosterStatus: 200, rosterHeld5xx: false, revokeRefuse: false,
    grantRefuse: null, patchRefuse: null, inviteRefuse: null, covers: [],
    me: null, meStatus: 200,
    calls: [], hold: new Set(), held: [],
  };
  const okr = (data, status) => ({ ok: true, status: status || 200, data });
  function answer(name, args, make) {
    S.calls.push({ name, args });
    return new Promise((resolve) => {
      const go = () => resolve(make());
      if (S.hold.has(name)) S.held.push({ name, args, go }); else Promise.resolve().then(go);
    });
  }
  S.release = (name, pick) => {
    const take = S.held.filter((h) => h.name === name && (!pick || pick(h)));
    S.held = S.held.filter((h) => take.indexOf(h) < 0);
    take.forEach((h) => h.go());
    return take.length;
  };
  S.count = (name) => S.calls.filter((c) => c.name === name).length;
  const access = (id) => S.access[id] || (S.access[id] = { entities: [], caps: [], implicit: false });
  const flTeam = {
    roster: () => answer('roster', [], () => {
      if (S.rosterHeld5xx) return { ok: false, status: 503, data: { detail: 'unavailable' } };
      return S.rosterStatus === 200 ? okr(clone(S.roster))
        : { ok: false, status: S.rosterStatus, data: { detail: 'only a tenant-owner or genesis can manage team members' } };
    }),
    entities: (id) => answer('entities', [id], () => okr({ user_id: id, entities: clone(access(id).entities), sees_all: false })),
    capabilities: (id) => answer('capabilities', [id], () => okr({ user_id: id, capabilities: clone(access(id).caps), implicit_all: access(id).implicit })),
    grant: (id, codes, level) => answer('grant', [id, codes, level], () => {
      if (S.grantRefuse) return { ok: false, status: S.grantRefuse.status, data: { detail: S.grantRefuse.detail } };
      const a = access(id);
      codes.forEach((c) => { a.entities = a.entities.filter((e) => e.code !== c).concat([{ code: c, level }]); });
      return okr({ status: 'granted', user_id: id, granted: codes.map((c) => ({ code: c, level, result: 'granted' })) }, 201);
    }),
    revoke: (id, code) => answer('revoke', [id, code], () => {
      if (S.revokeRefuse) return { ok: false, status: 400, data: { detail: 'cannot revoke your own entity access' } };
      const a = access(id); a.entities = a.entities.filter((e) => e.code !== code);
      return okr({ status: 'revoked', user_id: id, code, revoked: true });
    }),
    grantCapability: (id, cap) => answer('grantCapability', [id, cap], () => { access(id).caps.push(cap); return okr({ granted: true }, 201); }),
    revokeCapability: (id, cap) => answer('revokeCapability', [id, cap], () => okr({ revoked: true })),
    invite: (email, codes, level) => answer('invite', [email, codes, level], () => {
      const id = '00000000-0000-4000-8000-0000000000b' + (S.roster.length + 1);
      S.roster.push({ id, email, full_name: null, role: 'user', status: 'invited', active: true });
      return okr({ status: 'invited', user_id: id, account: 'created', results: [], full_name_set: false }, 201);
    }),
    remove: (id) => answer('remove', [id], () => {
      const p = S.roster.find((x) => x.id === id); p.status = 'disabled'; p.active = false;
      access(id).entities = [];
      return okr({ status: 'revoked', user_id: id, dropped: 1, disabled: true });
    }),
    history: () => answer('history', [], () => okr({ events: [], has_more: false, next_before: null, covers: clone(S.covers),
      not_covered: ['Name changes are recorded, but are not shown here yet.'] })),
  };
  const flApi = {
    authed: () => S.signedIn,
    authExpired: () => false,
    callX: (method, p, body) => answer('callX', [method, p, body], () => {
      if (method === 'GET' && p === '/api/team/me') {
        return S.meStatus === 200 ? okr(clone(S.me)) : { ok: false, status: S.meStatus, data: { detail: 'Method Not Allowed' } };
      }
      if (method === 'PATCH' && p.indexOf('/api/team/') === 0) {
        if (S.patchRefuse) return { ok: false, status: S.patchRefuse.status, data: { detail: S.patchRefuse.detail } };
        const id = decodeURIComponent(p.slice('/api/team/'.length));
        const person = S.roster.find((x) => x.id === id);
        const prev = person.full_name; person.full_name = body.full_name;
        return okr({ status: 'renamed', user_id: id, full_name: body.full_name, previous_full_name: prev, renamed: prev !== body.full_name });
      }
      if (method === 'POST' && p === '/api/team/invite') {
        if (S.inviteRefuse) return { ok: false, status: S.inviteRefuse.status, data: { detail: S.inviteRefuse.detail } };
        const id = '00000000-0000-4000-8000-0000000000c' + (S.roster.length + 1);
        S.roster.push({ id, email: body.email, full_name: body.full_name || null, role: 'user', status: 'invited', active: true });
        return okr({ status: 'invited', user_id: id, account: 'created', results: [], full_name_set: !!body.full_name }, 201);
      }
      return { ok: false, status: 404, data: { detail: 'Not Found' } };
    }),
  };
  const flEntities = { listX: () => answer('companies', [], () => okr(clone(S.companies))) };

  // the clock
  let now = 0, seq = 0;
  let timers = [];
  const clock = {
    setTimeout(fn, ms) { const id = ++seq; timers.push({ id, at: now + Math.max(0, +ms || 0), fn }); return id; },
    clearTimeout(id) { timers = timers.filter((t) => t.id !== id); },
    now: () => now,
    async advance(ms) {
      const target = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at || a.id - b.id);
        const t = timers[0];
        if (!t || t.at > target) break;
        timers.shift(); now = t.at; t.fn(); await flush();
      }
      now = target; await flush();
    },
  };

  const doc = createDocument(BODY);
  const win = {
    document: doc, console, URL, navigator: {},
    location: { href: 'https://board.example.test/layers/team-access/artifact/index.html' },
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, performance: { now: clock.now },
    confirm: () => true,
    flApi, flTeam, flEntities, flAuth: { email: () => 'owner@rivergate.test' },
  };
  win.window = win;
  if (opts.setup) opts.setup(S);
  vm.runInContext(opts.script || SCRIPT, vm.createContext(win), { filename: 'team-access-inline.js' });
  return { S, doc, win, clock };
}

/* ── reading the screen ── */
// every Manage-card control except Close (Close changes nothing, and its handler already ignores a click while busy)
function manageButtons(doc) { return Array.from(doc.querySelectorAll('#ta-manage button')).filter((b) => b.id !== 'ta-mg-close'); }
function allDisabled(doc) { const b = manageButtons(doc); return b.length > 0 && b.every((x) => x.disabled); }
function anyEnabled(doc) { return manageButtons(doc).some((x) => !x.disabled); }
function companyRow(doc, code) {
  for (const tr of doc.querySelectorAll('#ta-manage tr')) {
    if (tr.querySelector('.ta-actions') && tr.textContent.indexOf('(' + code + ')') >= 0) return tr;
  }
  return null;
}
function actionAt(doc, code, i) { const tr = companyRow(doc, code); return tr ? tr.querySelectorAll('.ta-actions button')[i] || null : null; }
async function openManage(t, id) {
  const b = t.doc.querySelector('[data-manage="' + id + '"]');
  if (!b) throw new Error('no Manage button for ' + id);
  b.click(); await flush();
}
function mutant(find, repl) {
  if (SCRIPT.indexOf(find) < 0) throw new Error('mutant anchor gone (the guard moved?): ' + find);
  return SCRIPT.replace(find, repl);
}

/* ── the scenarios ── */
async function doubleClickRevoke(script) {
  const t = mount({ script });
  await flush();
  await openManage(t, MEMBER);
  const revoke = actionAt(t.doc, 'RIV_A', 1);           // a view row: [Grant edit] [Revoke]
  if (!revoke || revoke.textContent !== 'Revoke') throw new Error('Revoke is not the second action');
  revoke.click(); await flush();                         // the write answers and the re-read lands at once
  await t.clock.advance(300);                            // the second click of a double-click
  const there = actionAt(t.doc, 'RIV_A', 1);             // what now sits where Revoke was
  const label = there ? there.textContent : null;
  if (there) there.click();
  await flush();
  return { t, label, grantsAfterSecondClick: t.S.count('grant') };
}

(async function main() {
  section('1. TD-259 round 2 — a double-click on Revoke never becomes Grant edit');
  {
    const r = await doubleClickRevoke();
    ok(r.t.S.count('revoke') === 1, 'the first click revoked once');
    ok(r.label === 'Grant edit', 'the button that replaced Revoke is Grant edit (the trap is real): ' + r.label);
    ok(r.grantsAfterSecondClick === 0, 'the second click, 300 ms later, granted nothing');
    ok(allDisabled(r.t.doc), 'the controls are still held inside the double-click window');
    await r.t.clock.advance(250);                        // 550 ms after the click: released
    ok(!allDisabled(r.t.doc) && anyEnabled(r.t.doc), 'the controls come back once the window has passed');
    const ge = actionAt(r.t.doc, 'RIV_A', 1);
    ge.click(); await flush();
    ok(r.t.S.count('grant') === 1, 'a deliberate click after the window does grant (not locked for good)');
    const m = await doubleClickRevoke(mutant('var QUIET_MS = 450;', 'var QUIET_MS = 0;')
      .replace('var DOUBLE_CLICK_MS = 500;', 'var DOUBLE_CLICK_MS = 0;'));
    ok(m.grantsAfterSecondClick === 1, 'MUTANT (no quiet window): the same second click grants edit — the test can fail');
  }

  section('2. TD-259 RV5-A-1 — a stale access re-read does not give the controls back early');
  async function rv5a1(script) {
    const t = mount({ script });
    await flush();
    await openManage(t, MEMBER);
    t.S.hold.add('entities');
    actionAt(t.doc, 'RIV_A', 1).click(); await flush();  // Revoke: the write answers; its re-read (#1) is held
    t.doc.getElementById('ta-add-email').value = 'new@rivergate.test';
    t.doc.getElementById('ta-add').click(); await flush();   // Add person: roster re-read, then read #2 for everyone
    const forMember = t.S.held.filter((h) => h.args[0] === MEMBER).length;
    // release read #1 only (the write's own) — it is stale now
    const first = t.S.held.find((h) => h.args[0] === MEMBER);
    t.S.held = t.S.held.filter((h) => h !== first); first.go(); await flush();
    await t.clock.advance(1000);                         // well past the quiet window, inside the 5 s cap
    const heldEarly = allDisabled(t.doc);
    t.S.release('entities'); await flush();              // the newest read lands
    await t.clock.advance(600);
    return { t, forMember, heldEarly, after: !allDisabled(t.doc) };
  }
  {
    const r = await rv5a1();
    ok(r.forMember === 2, 'two access reads for the member were in flight (the race is set up): ' + r.forMember);
    ok(r.heldEarly, 'with only the stale read answered, every Manage control stays disabled');
    ok(r.after, 'once the newest read has landed, the controls come back');
    ok(companyRow(r.t.doc, 'RIV_A').textContent.indexOf('no access') >= 0, 'and they come back on the stored level (no access)');
    const m = await rv5a1(mutant('if(ACCESS_SEQ[p.id] !== seq) return ACCESS_WAIT[p.id];', 'if(ACCESS_SEQ[p.id] !== seq) return;'));
    ok(!m.heldEarly, 'MUTANT (stale read resolves at once): the controls come back early — the test can fail');
  }

  section('3. TD-259 RV5-A-2 — a stale roster re-read after Remove waits for the newer one');
  async function rv5a2(script) {
    const t = mount({ script });
    await flush();
    await openManage(t, MEMBER);
    t.S.hold.add('roster');
    t.doc.getElementById('ta-mg-remove').click(); await flush();   // Remove answers; its roster re-read (#1) is held
    t.doc.getElementById('ta-add-email').value = 'new@rivergate.test';
    t.doc.getElementById('ta-add').click(); await flush();         // Add person: roster re-read #2, held
    const inFlight = t.S.held.filter((h) => h.name === 'roster').length;
    const first = t.S.held.find((h) => h.name === 'roster');
    t.S.held = t.S.held.filter((h) => h !== first); first.go(); await flush();
    await t.clock.advance(1000);
    const heldEarly = allDisabled(t.doc);
    t.S.release('roster'); await flush();
    await t.clock.advance(600);
    return { t, inFlight, heldEarly };
  }
  {
    const r = await rv5a2();
    ok(r.inFlight === 2, 'two roster reads were in flight: ' + r.inFlight);
    ok(r.heldEarly, 'with only the stale roster read answered, the controls stay disabled');
    ok(!allDisabled(r.t.doc), 'the newest roster read lands, then the controls come back');
    const row = r.t.doc.querySelector('[data-manage="' + MEMBER + '"]').closest('tr');
    ok(row.textContent.indexOf('disabled') >= 0, 'the removed person is shown disabled, not active');
    const m = await rv5a2(mutant("if(x === 'stale') return ROSTER_WAIT;", "if(x === 'stale') return;"));
    ok(!m.heldEarly, 'MUTANT (stale roster read resolves at once): the controls come back early — the test can fail');
  }

  section('4. TD-259 R5B-3 — a 5xx after the session ended leaves the sign-in card up');
  {
    const t = mount();
    await flush();
    t.S.hold.add('roster');
    t.doc.getElementById('ta-refresh').click(); await flush();
    t.S.signedIn = false; t.S.rosterHeld5xx = true;
    t.S.release('roster'); await flush();
    const card = t.doc.getElementById('ta-state').textContent;
    ok(card.indexOf('SIGN IN REQUIRED') >= 0, 'the sign-in card is shown');
    ok(card.indexOf('COULD NOT LOAD') < 0, 'not "could not load" for a session that is gone');
  }

  section('5. TD-259 R5B-1 — a refused change answered after the session ended repaints the sign-in card');
  {
    const t = mount();
    await flush();
    await openManage(t, MEMBER);
    t.S.hold.add('revoke'); t.S.revokeRefuse = true;
    actionAt(t.doc, 'RIV_A', 1).click(); await flush();
    t.S.signedIn = false; t.win.TeamAccessTile.boot(); await flush();
    const before = t.doc.getElementById('ta-state').textContent;
    ok(before.indexOf('may or may not have been applied') >= 0, 'while the change is out: said as unknown');
    t.S.release('revoke'); await flush();
    const after = t.doc.getElementById('ta-state').textContent;
    ok(after.indexOf('the server answered your change') >= 0, 'the answer arrives: the card says the server answered');
    ok(after.indexOf('may or may not have been applied') < 0, 'and no longer says "may or may not"');
  }

  section('6. W2-31 — a member sees "What you can see"');
  {
    const t = mount({ setup(S) {
      S.rosterStatus = 403;
      S.me = { user_id: MEMBER, email: 'member@rivergate.test', role: 'user', tenant_id: 't',
        entities: [{ code: 'RIV_A', name: 'Rivergate Holdings LLC', level: 'view', active: true },
                   { code: 'RIV_B', name: 'Rivergate Rentals <LLC>', level: 'edit', active: false }],
        sees_all: false, capabilities: ['financials_sensitive'], cleared_for: ['financials_sensitive'], implicit_all: false };
    } });
    await flush();
    const st = t.doc.getElementById('ta-state');
    const txt = st.textContent;
    ok(t.S.calls.some((c) => c.name === 'callX' && c.args[0] === 'GET' && c.args[1] === '/api/team/me'), 'GET /api/team/me through the shared helper');
    ok(txt.indexOf('WHAT YOU CAN SEE') >= 0, 'the card is titled in plain words');
    ok(txt.indexOf('Rivergate Holdings LLC') >= 0 && txt.indexOf('you can see its records') >= 0, 'a view company in words');
    ok(txt.indexOf('Rivergate Rentals <LLC>') >= 0 && txt.indexOf('you can see and change its records') >= 0, 'an edit company in words');
    ok(st.innerHTML.indexOf('<LLC>') < 0 && st.querySelector('llc') === null, 'a company name is escaped, never markup');
    ok(txt.indexOf('no longer active') >= 0, 'an inactive company is marked');
    ok(/Financial figures \(sensitive\): yes/.test(txt) && /Occupant personal information: no/.test(txt), 'clearances yes / no');
    ok(txt.indexOf('Member') >= 0 && txt.indexOf('ask the owner of this account') >= 0, 'role in words, and who can change it');
    ok(t.doc.getElementById('ta-live').style.display === 'none', 'the owner-only screen stays hidden');
  }
  {
    const t = mount({ setup(S) {
      S.rosterStatus = 403;
      S.me = { user_id: MEMBER, email: 'member@rivergate.test', role: 'user', entities: [], sees_all: false,
        capabilities: [], cleared_for: [], implicit_all: false };
    } });
    await flush();
    const txt = t.doc.getElementById('ta-state').textContent;
    ok(txt.indexOf('You don’t have access to any companies yet.') >= 0, 'the frozen no-access sentence, exactly');
    ok(txt.indexOf('Ask the owner of this account to give you access.') >= 0, 'the frozen ask-the-owner sentence, exactly');
  }
  {
    const t = mount({ setup(S) { S.rosterStatus = 403; S.meStatus = 405; } });
    await flush();
    const txt = t.doc.getElementById('ta-state').textContent;
    ok(txt.indexOf('This server cannot show your own access yet.') >= 0, 'an older server (405) is said plainly');
    ok(txt.indexOf('405') < 0, 'with no status number on the screen');
  }

  section('7. W2-31 — rename from the Manage card');
  {
    const t = mount();
    await flush();
    await openManage(t, MEMBER);
    const input = t.doc.getElementById('ta-mg-name');
    ok(input && input.value === '', 'the name box starts empty for an unnamed person');
    input.value = '  Mo   <img src=x onerror=alert(1)> ';
    t.doc.getElementById('ta-mg-rename').click(); await flush();
    const patch = t.S.calls.find((c) => c.name === 'callX' && c.args[0] === 'PATCH');
    ok(patch && patch.args[1] === '/api/team/' + encodeURIComponent(MEMBER), 'PATCH /api/team/{id}');
    ok(patch && patch.args[2].full_name === 'Mo <img src=x onerror=alert(1)>', 'the name is sent cleaned (whitespace collapsed)');
    ok(t.S.count('roster') >= 2, 'the roster is re-read after the rename');
    ok(t.doc.querySelector('#ta-roster img') === null && t.doc.querySelector('#ta-manage img') === null, 'the name is escaped everywhere');
    ok(t.doc.getElementById('ta-roster').textContent.indexOf('Mo <img src=x onerror=alert(1)>') >= 0, 'the roster shows the new name');
    ok(t.doc.getElementById('ta-mg-msg').textContent.indexOf('Name saved') >= 0, 'the line says the name was saved');
    ok(allDisabled(t.doc), 'the rename holds the controls like every Manage-card write');
    await t.clock.advance(600);
    ok(!allDisabled(t.doc), 'and gives them back after the window');
    // the same name again: nothing sent
    const n = t.S.count('callX');
    t.doc.getElementById('ta-mg-rename').click(); await flush();
    ok(t.S.count('callX') === n, 'saving the same name sends nothing');
  }

  section('8. W2-31 — add a person with a name; the link to send');
  {
    const t = mount();
    await flush();
    t.doc.getElementById('ta-add-name').value = ' Sam   Rivers ';
    t.doc.getElementById('ta-add-email').value = 'sam@rivergate.test';
    t.doc.getElementById('ta-add').click(); await flush();
    const post = t.S.calls.find((c) => c.name === 'callX' && c.args[0] === 'POST' && c.args[1] === '/api/team/invite');
    ok(post && post.args[2].full_name === 'Sam Rivers' && post.args[2].email === 'sam@rivergate.test', 'the name rides the invite');
    ok(t.S.count('invite') === 0, 'not through the nameless flTeam.invite');
    const msg = t.doc.getElementById('ta-add-msg');
    ok(msg.textContent.indexOf('Name saved') >= 0, 'the answer says the name was saved');
    const link = t.doc.getElementById('ta-add-link');
    ok(link && link.value === 'https://board.example.test/', 'the Command Center link is shown to send: ' + (link && link.value));
    ok(msg.textContent.indexOf('No invitation email is sent yet') >= 0, 'and it says no email is sent yet');
    ok(t.doc.getElementById('ta-add-name').value === '', 'the form is cleared');
    // without a name: the existing call, no name key
    t.doc.getElementById('ta-add-email').value = 'nameless@rivergate.test';
    t.doc.getElementById('ta-add').click(); await flush();
    ok(t.S.count('invite') === 1, 'no name: the existing flTeam.invite');
  }

  section('9. Plain words — nothing developer-shaped on the screen');
  {
    const t = mount();
    await flush();
    await openManage(t, OWNER);
    const txt = t.doc.body.textContent;
    ok(!/\/api\//.test(txt), 'no API paths on the page');
    ok(!/HTTP \d/.test(txt), 'no HTTP status codes on the page');
    ok(!/genesis|tenant/i.test(txt), 'no "genesis" or "tenant"');
    ok(txt.indexOf('Owner') >= 0 && txt.indexOf('Member') >= 0, 'roles in words (Owner, Member)');
    ok(txt.indexOf('financials_sensitive') < 0, 'no capability keys');
    // a failed write is said without "HTTP"
    t.S.revokeRefuse = true;
    await openManage(t, MEMBER);
    actionAt(t.doc, 'RIV_A', 1).click(); await flush();
    const line = t.doc.getElementById('ta-mg-msg').textContent;
    ok(line.indexOf('Not applied.') >= 0 && line.indexOf('HTTP') < 0, 'a refusal in words: ' + line.slice(0, 80));
  }

  section('10. Fix round 1, C-2 — the server\'s refusals in plain words, never its field and role names');
  const LEAK = /tenant|genesis|Value error|full_name|entity_codes|The server said/i;
  async function refusals(script) {
    const out = {};
    // (a) rename: another owner removed the person first — PATCH answers 404
    {
      const t = mount({ script, setup(S) { S.patchRefuse = { status: 404, detail: 'user not found in your tenant' }; } });
      await flush();
      await openManage(t, MEMBER);
      t.doc.getElementById('ta-mg-name').value = 'Mo Rivers';
      t.doc.getElementById('ta-mg-rename').click(); await flush();
      out.rename = t.doc.getElementById('ta-mg-msg').textContent;
      out.renameBody = t.doc.body.textContent;
    }
    // (b) add person with a control character in the name — invite answers 422 in pydantic's shape
    {
      const t = mount({ script, setup(S) { S.inviteRefuse = { status: 422, detail: [{ loc: ['body', 'full_name'],
        msg: 'Value error, full_name must not contain control characters', type: 'value_error' }] }; } });
      await flush();
      t.doc.getElementById('ta-add-name').value = 'Sam Rivers';
      t.doc.getElementById('ta-add-email').value = 'sam@rivergate.test';
      t.doc.getElementById('ta-add').click(); await flush();
      out.invite = t.doc.getElementById('ta-add-msg').textContent;
      out.inviteBody = t.doc.body.textContent;
    }
    // (c) grant by a typed code that belongs to another account (403), (d) to an account not linked yet (409),
    // (e) to platform support (403)
    for (const [k, st, detail] of [['outside', 403, "entity_codes outside your tenant: ['ELSEWHERE_1']"],
                                   ['notenant', 409, 'that account has no tenant yet'],
                                   ['genesis', 403, 'cannot modify the genesis account']]) {
      const t = mount({ script, setup(S) { S.grantRefuse = { status: st, detail }; } });
      await flush();
      await openManage(t, MEMBER);
      t.doc.getElementById('ta-mg-code').value = 'ELSEWHERE_1';
      t.doc.getElementById('ta-mg-grant-typed').click(); await flush();
      out[k] = t.doc.getElementById('ta-mg-msg').textContent;
    }
    return out;
  }
  {
    const r = await refusals();
    ok(r.rename.indexOf('Not found.') >= 0 && r.rename.indexOf('not on this account any more') >= 0, 'rename 404 in words: ' + r.rename);
    ok(!LEAK.test(r.renameBody), 'rename 404: no "tenant"/"genesis"/field names anywhere on the page');
    ok(r.invite.indexOf('Not accepted.') >= 0 && r.invite.indexOf('The name has characters that are not allowed.') >= 0, 'invite 422 in words: ' + r.invite);
    ok(!LEAK.test(r.inviteBody), 'invite 422: no "Value error", no "full_name" anywhere on the page');
    ok(r.outside.indexOf('That company is not on this account.') >= 0 && !LEAK.test(r.outside), 'grant 403 (another account) in words: ' + r.outside);
    ok(r.notenant.indexOf('isn’t linked to an account yet') >= 0 && !LEAK.test(r.notenant), 'grant 409 (no account) in words: ' + r.notenant);
    ok(r.genesis.indexOf('platform support') >= 0 && !LEAK.test(r.genesis), 'grant 403 (platform support) in words: ' + r.genesis);
    const m = await refusals(mutant('for(var i=0;i<PLAIN.length;i++){', 'for(var i=0;i<0;i++){'));
    ok(LEAK.test(m.renameBody) && LEAK.test(m.inviteBody), 'MUTANT (no mapping): the raw details reach the page — the test can fail');
  }
  {
    // an unknown detail is still shown — as the server's words, never swallowed
    const t = mount({ setup(S) { S.patchRefuse = { status: 409, detail: 'something new went wrong' }; } });
    await flush();
    await openManage(t, MEMBER);
    t.doc.getElementById('ta-mg-name').value = 'Mo Rivers';
    t.doc.getElementById('ta-mg-rename').click(); await flush();
    const line = t.doc.getElementById('ta-mg-msg').textContent;
    ok(line.indexOf('The server said: “something new went wrong”') >= 0, 'an unknown detail falls back to the server\'s words: ' + line);
  }

  section('11. Fix round 1, C-1 — the banner promises the history only for what the history shows');
  {
    const t = mount();
    await flush();
    const b = t.doc.getElementById('ta-banner-rec').textContent;
    ok(b.indexOf('Name changes are recorded too, but are not shown there yet.') >= 0, 'without TEAM_RENAME in covers: name changes are said to be missing from the history');
    ok(b.indexOf('Changes made here are recorded in the history below') < 0, 'and the banner does not claim every change made here is in the history');
  }
  {
    const t = mount({ setup(S) { S.covers = ['ENTITY_GRANT', 'TEAM_INVITE', 'TEAM_RENAME']; } });
    await flush();
    const b = t.doc.getElementById('ta-banner-rec').textContent;
    ok(b.indexOf('Changes made here are recorded in the history below') >= 0, 'once the history covers TEAM_RENAME: the full sentence');
  }

  section('12. Fix round 1, C-3 — a granted code with no company found is not shown as accessible');
  {
    const t = mount({ setup(S) {
      S.rosterStatus = 403;
      S.me = { user_id: MEMBER, email: 'member@rivergate.test', role: 'user',
        entities: [{ code: 'RIV_A', name: 'Rivergate Holdings LLC', level: 'view', active: true },
                   { code: 'RIV_GONE', name: null, level: 'view', active: null }],
        sees_all: false, capabilities: [], cleared_for: [], implicit_all: false };
    } });
    await flush();
    const items = Array.from(t.doc.querySelectorAll('#ta-state li')).map((li) => li.textContent);
    const gone = items.find((x) => x.indexOf('RIV_GONE') >= 0) || '';
    ok(gone.indexOf('company details could not be found') >= 0, 'the missing company is said: ' + gone);
    ok(gone.indexOf('you can see its records') < 0, 'and is not claimed as a company whose records you can see');
    const a = items.find((x) => x.indexOf('Rivergate Holdings LLC') >= 0) || '';
    ok(a.indexOf('you can see its records') >= 0, 'a found company is still said as before');
  }

  console.log(`team_access: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  FAIL: threw ' + (e && e.stack || e)); process.exit(1); });
