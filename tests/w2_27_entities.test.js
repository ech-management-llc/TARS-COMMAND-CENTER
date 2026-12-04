'use strict';
/* W2-27 — the Entities screen end to end, run (not grepped). Plain node, no dependencies.
   Run:  node tests/w2_27_entities.test.js   (exit code 1 on failure)

   The tile's own inline script runs in a vm against tests/mini_dom.js with a fake FL API (made-up "Rivergate"
   companies only; nothing reaches a network):
     1. filing facts and door counts from GET /api/entities/registry reach the detail rows and the KPIs;
     2. TD-266: a member (role user) who holds companies is offered no create, no edit and no remove; an owner is;
        an unknown role keeps the old behaviour (offered; the click-time check decides);
     3. a 409 on remove lists the companies under it; the owner alone is offered the cascade, after a confirm;
     4. a removed company can be restored (PATCH active=true) and comes back to the list;
     5. name / type / bank edits send only what changed;
     6. filing details: a full EIN is refused before anything is sent — typed or pasted the way a browser does it
        (cut to the box's maxlength); a good save sends only changed fields;
     7. the registry route missing (405 from a server without it, or 404) or the database update missing: the screen
        says so, never a guess;
     8. every value is escaped (all five characters);
     9. saving one editor keeps what was typed but not saved in the other. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument, Event } = require('./mini_dom');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'layers/entities/artifact/index.html'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const settle = async (n) => { for (let i = 0; i < (n || 30); i++) await new Promise((r) => setImmediate(r)); };

function bodyHtml() {
  const body = HTML.slice(HTML.indexOf('<body>') + 6, HTML.lastIndexOf('</body>'));
  return body.replace(/<script[\s\S]*?<\/script>/gi, '');
}
function tileScript() {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(HTML))) { if (m[1].indexOf('function mapEntity') >= 0) return m[1]; }
  throw new Error('no tile script');
}

const A = 'aaaaaaaa-0000-0000-0000-000000000001', B = 'aaaaaaaa-0000-0000-0000-000000000002';
const R = 'aaaaaaaa-0000-0000-0000-000000000009';
function ent(id, code, name, extra) {
  return Object.assign({ id, code, name, legal_form: 'LLC', primary_bank: 'Sample Bank', parent_entity_id: null,
    ownership_pct: null, active: true, is_ech: false, tenant_id: 't1' }, extra || {});
}
const LIST = [ent(A, 'RIV_A', 'RIVERGATE HOLDINGS LLC'), ent(B, 'RIV_B', 'RIVERGATE NORTH LLC', { parent_entity_id: A, ownership_pct: '100.00' })];
function registry(over) {
  return Object.assign({
    registry_available: true, registry_detail: null, doors_available: true, doors_detail: null,
    entities: [
      { entity_id: A, code: 'RIV_A', formation_state: 'TX', formation_date: '2019-03-04', registered_agent: 'Sample Agent Co',
        sos_file_number: '0801234567', annual_report_due: '2020-05-15', ein_last4: '0042',
        annual_report: { status: 'overdue', next_due: '2020-05-15' }, doors: 9, properties: 4, properties_without_doors: 1,
        properties_doors_mismatch: 1 },
      { entity_id: B, code: 'RIV_B', formation_state: null, formation_date: null, registered_agent: null, sos_file_number: null,
        annual_report_due: null, ein_last4: null, annual_report: { status: null, next_due: null }, doors: 6, properties: 1,
        properties_without_doors: 0, properties_doors_mismatch: 0 },
    ],
  }, over || {});
}

/* One screen. opts.role: 'owner' | 'user' | 'genesis' | null (GET /api/me 404). opts.api(method, path, body) may
   answer first; otherwise the defaults below. */
async function makeScreen(opts) {
  opts = opts || {};
  const doc = createDocument(bodyHtml());
  const calls = [];
  const state = { list: JSON.parse(JSON.stringify(opts.list || LIST)), removed: JSON.parse(JSON.stringify(opts.removed || [])),
    confirm: opts.confirm === undefined ? true : opts.confirm, confirms: [] };
  function api(method, p, body) {
    const own = opts.api && opts.api(method, p, body, state);
    if (own) return own;
    if (method === 'GET' && p === '/api/entities') return { ok: true, status: 200, data: state.list.filter((e) => e.active) };
    if (method === 'GET' && p === '/api/entities?include_inactive=true') return { ok: true, status: 200, data: state.list.concat(state.removed) };
    if (method === 'GET' && p === '/api/entities/registry') return { ok: true, status: 200, data: opts.registry || registry() };
    if (method === 'GET' && p === '/api/me') {
      if (opts.role === null || opts.role === undefined) return { ok: false, status: 404, data: { detail: 'Not Found' } };
      return { ok: true, status: 200, data: { role: opts.role, tenant_id: 't1', is_genesis: opts.role === 'genesis' } };
    }
    const m = /^\/api\/entities\/([^/?]+)$/.exec(p);
    if (method === 'PATCH' && m) {
      const id = decodeURIComponent(m[1]);
      const row = state.list.concat(state.removed).find((e) => e.id === id);
      Object.assign(row, body);
      return { ok: true, status: 200, data: row };
    }
    const rg = /^\/api\/entities\/([^/?]+)\/registry$/.exec(p);
    if (method === 'PATCH' && rg) {
      const due = body.annual_report_due;
      return { ok: true, status: 200, data: Object.assign({ entity_id: decodeURIComponent(rg[1]), code: 'RIV_A', formation_state: 'TX',
        formation_date: '2019-03-04', registered_agent: 'Sample Agent Co', sos_file_number: '0801234567', ein_last4: '0042',
        annual_report_due: '2020-05-15', doors: null }, body, { annual_report: { status: due ? 'current' : null, next_due: due || null } }) };
    }
    return { ok: false, status: 503, data: null };
  }
  const win = {
    document: doc, console, URL, setTimeout, clearTimeout, Event,
    confirm: (q) => { state.confirms.push(q); return state.confirm; },
    addEventListener() {}, removeEventListener() {}, postMessage() {},
  };
  win.window = win; win.parent = win; win.self = win;
  win.flApi = {
    authed: () => true, authExpired: () => false,
    callX(method, p, body) { calls.push({ method, path: p, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) }); return Promise.resolve(api(method, p, body)); },
  };
  win.flEntities = {
    listX: () => win.flApi.callX('GET', '/api/entities'),
    createX: (b) => win.flApi.callX('POST', '/api/entities', b),
  };
  win.flMe = { read: () => (opts.me ? opts.me : win.flApi.callX('GET', '/api/me')) };
  win.flAccess = { classify: () => Promise.resolve({ kind: 'has', mayCreate: false }), mayCreateNow: () => Promise.resolve({ ok: true, a: { kind: 'has' } }) };
  vm.runInContext(tileScript(), vm.createContext(win), { filename: 'entities-tile.js' });
  await settle();
  const $ = (sel) => doc.querySelector(sel);
  const txt = (sel) => { const el = $(sel); return el ? el.textContent.replace(/\s+/g, ' ').trim() : ''; };
  return { doc, win, calls, state, $, txt };
}
const shown = (el) => !!el && el.style.display !== 'none';
// what a browser does when a person types or pastes into a box: the text is cut to the box's maxlength
function typeInto(el, text) { const ml = el.getAttribute('maxlength'); el.value = ml === null ? text : text.slice(0, Number(ml)); }
const writes = (s) => s.calls.filter((c) => c.method !== 'GET');

(async () => {
  section('1. filing facts and doors from the registry');
  {
    const s = await makeScreen({ role: 'owner' });
    const det = s.txt('#ent-detail-rows');
    ok(/EIN \(last 4\)\s*ends in 0042/.test(det), 'the EIN shows as its last four only: ' + det);
    ok(/Formed\s*2019-03-04 in TX/.test(det), 'formation date and state');
    ok(/Registered agent\s*Sample Agent Co/.test(det) && /SOS file number\s*0801234567/.test(det), 'agent and file number');
    ok(/Doors owned\s*9 · 1 property has no door count on file/.test(det), 'doors with the honest note: ' + det);
    ok(/1 where the unit list and the door count differ/.test(det), 'the drift is named, not hidden');
    ok(/Overdue · was 2020-05-15/.test(det), 'the annual report status');
    const kpis = s.txt('#ent-kpis');
    ok(/TOTAL DOORS\s*15\s*across 5 properties you can see · 1 with no door count/.test(kpis), 'the door KPI sums the visible doors: ' + kpis);
    ok(/FILINGS DUE\s*1\s*annual reports overdue or due within 60 days · 1 with no date on file/.test(kpis), 'the filings KPI: ' + kpis);
    ok(s.calls.some((c) => c.path === '/api/entities/registry'), 'the registry was read');
    ok(!/Ellis/.test(s.txt('.preview-banner')) && /Ask Dean/.test(s.txt('.preview-banner')), 'the banner names Dean, the registry lead');
  }

  section('2. who is offered create, edit and remove (TD-266)');
  {
    const owner = await makeScreen({ role: 'owner' });
    ok(shown(owner.$('#ent-add')), 'an owner who holds companies is offered the add form');
    ok(!!owner.$('[data-del]') && !!owner.$('#ent-ed-save') && !!owner.$('#ent-reg-save'), 'an owner gets remove and both editors');
    const member = await makeScreen({ role: 'user' });
    ok(!shown(member.$('#ent-add')), 'a member (role user) who holds companies is offered NO add form');
    ok(!member.$('[data-del]') && !member.$('#ent-ed-save') && !member.$('#ent-reg-save') && !member.$('[data-par]') && !member.$('[data-own]'),
      'a member is offered no remove, no editor, no parent or ownership control');
    ok(/Only the account’s owner can change a company’s details/.test(member.txt('#ent-edit')), 'and is told who can');
    ok(/ends in 0042/.test(member.txt('#ent-detail-rows')), 'a member still reads the filing facts');
    const unknown = await makeScreen({ role: null });
    ok(shown(unknown.$('#ent-add')), 'with no role answer the old behaviour stands (offered; the click-time check decides)');
    // the form is held while the role is still out, then follows the answer
    let release;
    const held = await makeScreen({ role: 'owner', me: new Promise((r) => { release = r; }) });
    ok(!shown(held.$('#ent-add')), 'while the role is still out, no add form is offered');
    release({ ok: true, status: 200, data: { role: 'owner', tenant_id: 't1' } }); await settle();
    ok(shown(held.$('#ent-add')), 'once the server says owner, the add form is offered');
  }

  section('3. remove with companies under it (409) — cascade for the owner only');
  {
    const api409 = (m, p, b, st) => {
      if (m === 'DELETE' && p === '/api/entities/' + A) return { ok: false, status: 409, data: { detail: { error: 'entity has active children', blocking_children: [{ id: B, code: 'RIV_B', name: 'RIVERGATE NORTH LLC' }] } } };
      if (m === 'DELETE' && p === '/api/entities/' + A + '?cascade=true') {
        st.list.forEach((e) => { e.active = false; }); st.removed = []; return { ok: true, status: 200, data: { status: 'soft-deleted', id: A, cascade: true, children_affected: 1 } };
      }
      return null;
    };
    const s = await makeScreen({ role: 'owner', api: api409 });
    s.$('[data-del="' + A + '"]').click(); await settle();
    const msg = s.txt('#ent-del-msg');
    ok(/Not removed\. RIVERGATE HOLDINGS LLC still has 1 company under it:\s*RIVERGATE NORTH LLC/.test(msg), 'the 409 lists the companies under it: ' + msg);
    const btn = s.$('[data-del-cascade="' + A + '"]');
    ok(!!btn && btn.textContent.trim() === 'Remove RIVERGATE HOLDINGS LLC and every company under it', 'the owner is offered the cascade, worded without a count: ' + (btn && btn.textContent));
    s.state.confirm = false; btn.click(); await settle();
    ok(!s.calls.some((c) => /cascade=true/.test(c.path)), 'declining the confirm sends nothing');
    s.state.confirm = true; s.$('[data-del-cascade="' + A + '"]').click(); await settle();
    ok(s.calls.some((c) => c.method === 'DELETE' && c.path === '/api/entities/' + A + '?cascade=true'), 'confirming sends the cascade');
    ok(/AND every company under it/.test(s.state.confirms[s.state.confirms.length - 1]), 'the confirm says the whole branch goes');
    ok(s.$('#ent-rows').textContent.indexOf('RIVERGATE') < 0, 'both companies leave the roster');
    ok(/Removed\. RIVERGATE HOLDINGS LLC and the 1 company under it left the active list/.test(s.txt('#ent-del-msg')), 'and the screen says so');
    ok(s.calls.filter((c) => c.path === '/api/entities?include_inactive=true').length >= 2, 'the removed list is re-read');

    const u = await makeScreen({ role: null, api: api409 });
    u.$('[data-del="' + A + '"]').click(); await settle();
    ok(!u.$('[data-del-cascade]'), 'with no known owner role, no cascade is offered');
    ok(/Only the account’s owner can remove a company together with the companies under it/.test(u.txt('#ent-del-msg')), 'and the screen says who can');

    // three levels: A -> B -> C. The 409 names only B (the direct child), the server's children_affected counts only B,
    // but the cascade removes B and C: the screen counts the whole branch.
    const C = 'aaaaaaaa-0000-0000-0000-000000000003';
    const deep = LIST.concat([ent(C, 'RIV_C', 'RIVERGATE SOUTH LLC', { parent_entity_id: B })]);
    const d = await makeScreen({ role: 'owner', list: deep, api: api409 });
    d.$('[data-del="' + A + '"]').click(); await settle();
    ok(/still has 1 company under it:\s*RIVERGATE NORTH LLC/.test(d.txt('#ent-del-msg')), 'the 409 lists the direct child');
    d.$('[data-del-cascade="' + A + '"]').click(); await settle();
    ok(d.$('#ent-rows').textContent.indexOf('RIVERGATE') < 0, 'all three leave the roster');
    ok(/Removed\. RIVERGATE HOLDINGS LLC and the 2 companies under it left the active list/.test(d.txt('#ent-del-msg')), 'the result counts the whole branch: ' + d.txt('#ent-del-msg'));
  }

  section('4. restore a removed company');
  {
    const removed = [ent(R, 'RIV_OLD', 'RIVERGATE OLD LLC', { active: false })];
    const s = await makeScreen({ role: 'owner', removed });
    ok(shown(s.$('#ent-removed')) && /RIVERGATE OLD LLC/.test(s.txt('#ent-removed-rows')), 'the removed company is listed');
    s.$('[data-restore="' + R + '"]').click(); await settle();
    const w = writes(s).pop();
    eq(w && { method: w.method, path: w.path, body: w.body }, { method: 'PATCH', path: '/api/entities/' + R, body: { active: true } }, 'restore sends active=true');
    ok(/RIVERGATE OLD LLC/.test(s.txt('#ent-rows')), 'it is back on the roster');
    ok(!shown(s.$('#ent-removed')), 'and the removed list is empty again');
    ok(/Restored\. RIVERGATE OLD LLC is back on the active list/.test(s.txt('#ent-removed-msg')), 'the screen says so');
    const m = await makeScreen({ role: 'user', removed });
    ok(!shown(m.$('#ent-removed')), 'a member is offered no restore');
  }

  section('5. name, type and bank');
  {
    const s = await makeScreen({ role: 'owner' });
    s.$('#ent-ed-save').click(); await settle();
    ok(/No change to save/.test(s.txt('#ent-ed-msg')) && !writes(s).length, 'nothing changed: nothing sent');
    s.$('#ent-ed-name').value = 'RIVERGATE HOLDINGS II LLC';
    s.$('#ent-ed-bank').value = '';
    s.$('#ent-ed-save').click(); await settle();
    const w = writes(s).pop();
    eq(w && { method: w.method, path: w.path, body: w.body },
      { method: 'PATCH', path: '/api/entities/' + A, body: { name: 'RIVERGATE HOLDINGS II LLC', primary_bank: '' } }, 'only the changed fields are sent');
    ok(/RIVERGATE HOLDINGS II LLC/.test(s.txt('#ent-head')) && /Saved/.test(s.txt('#ent-ed-msg')), 'the echo is shown');
    s.$('#ent-ed-name').value = '   ';
    s.$('#ent-ed-save').click(); await settle();
    ok(/can’t be blank/.test(s.txt('#ent-ed-msg')) && writes(s).length === 1, 'a blank name is refused before sending');
  }

  section('6. filing details');
  {
    const s = await makeScreen({ role: 'owner' });
    const ml = s.$('#ent-reg-ein').getAttribute('maxlength');
    ok(ml === null || Number(ml) >= 11, 'the EIN box is wide enough for a pasted full EIN to reach the check (maxlength ' + ml + ')');
    typeInto(s.$('#ent-reg-ein'), '123456789');
    s.$('#ent-reg-save').click(); await settle();
    ok(/Only the last 4 digits of the EIN are kept/.test(s.txt('#ent-reg-msg')) && !writes(s).length, 'a pasted full EIN is refused and nothing is sent');
    ok(s.$('#ent-reg-ein').value === '123456789', 'what was pasted stays on screen to correct');
    typeInto(s.$('#ent-reg-ein'), '12-3456789');
    s.$('#ent-reg-save').click(); await settle();
    ok(/Only the last 4 digits of the EIN are kept/.test(s.txt('#ent-reg-msg')) && !writes(s).length, 'a pasted dashed full EIN is refused too');
    s.$('#ent-reg-ein').value = '0099';
    s.$('#ent-reg-due').value = '2027-05-15';
    s.$('#ent-reg-save').click(); await settle();
    const w = writes(s).pop();
    eq(w && { method: w.method, path: w.path, body: w.body },
      { method: 'PATCH', path: '/api/entities/' + A + '/registry', body: { annual_report_due: '2027-05-15', ein_last4: '0099' } }, 'only changed filing fields are sent');
    const det = s.txt('#ent-detail-rows');
    ok(/ends in 0099/.test(det) && /Current · next 2027-05-15/.test(det), 'the echo is shown: ' + det);
    ok(/Doors owned\s*9/.test(det), 'the door count is kept (the echo carries none)');
    ok(/on your calendar for 2027-05-15/.test(s.txt('#ent-reg-msg')), 'the screen says the date went on the calendar');
    s.$('#ent-reg-agent').value = '';
    s.$('#ent-reg-save').click(); await settle();
    eq(writes(s).pop().body, { registered_agent: null }, 'a cleared box clears the field');

    const e503 = await makeScreen({ role: 'owner', api: (m, p) => (m === 'PATCH' && /\/registry$/.test(p) ? { ok: false, status: 503, data: { detail: 'Company filing details need a database update that has not been applied yet. Nothing was changed.' } } : null) });
    e503.$('#ent-reg-ein').value = '1111';
    e503.$('#ent-reg-save').click(); await settle();
    ok(/Not saved\. Company filing details need a database update/.test(e503.txt('#ent-reg-msg')), 'a 503 is shown in the server’s words');
    ok(e503.$('#ent-reg-ein').value === '1111' && !e503.$('#ent-reg-save').disabled, 'and the editor is usable again with the typed value');
  }

  section('7. registry missing: the screen says so, never a guess');
  {
    // a server without the registry route answers 405 (GET matches PATCH/DELETE /api/entities/{id} by path)
    const s405 = await makeScreen({ role: 'owner', api: (m, p) => (p === '/api/entities/registry' ? { ok: false, status: 405, data: { detail: 'Method Not Allowed' } } : null) });
    const det = s405.txt('#ent-detail-rows');
    ok(/EIN \(last 4\)\s*—/.test(det) && /Doors owned\s*—/.test(det), 'unknowns stay "—"');
    ok(/aren’t available on this server yet/.test(s405.txt('#ent-reg-note')), 'the 405 note says the server does not have it yet: ' + s405.txt('#ent-reg-note'));
    ok(!/Reload to try again/.test(s405.txt('#ent-reg-note')), 'and does not send the person to reload');
    ok(s405.$('#ent-reg-save').disabled, 'the filing editor cannot save');
    ok(/TOTAL DOORS\s*—\s*not available yet/.test(s405.txt('#ent-kpis')), 'no made-up door total');
    const s404 = await makeScreen({ role: 'owner', api: (m, p) => (p === '/api/entities/registry' ? { ok: false, status: 404, data: { detail: 'Not Found' } } : null) });
    ok(/aren’t available on this server yet/.test(s404.txt('#ent-reg-note')), 'a 404 reads the same');
    const s500 = await makeScreen({ role: 'owner', api: (m, p) => (p === '/api/entities/registry' ? { ok: false, status: 500, data: null } : null) });
    ok(/couldn’t be loaded just now \(error 500\)\. Reload to try again/.test(s500.txt('#ent-reg-note')), 'a real failure still says so');
    const nodb = await makeScreen({ role: 'owner', registry: registry({ registry_available: false, registry_detail: 'Filing details need a database update that has not been applied yet.',
      entities: registry().entities.map((x) => Object.assign({}, x, { ein_last4: null, formation_state: null, formation_date: null, registered_agent: null, sos_file_number: null, annual_report_due: null, annual_report: { status: null, next_due: null } })) }) });
    ok(/database update that has not been applied yet/.test(nodb.txt('#ent-reg-note')), 'a missing database update is named');
    ok(/Doors owned\s*9/.test(nodb.txt('#ent-detail-rows')), 'doors still show');
    ok(/FILINGS DUE\s*—/.test(nodb.txt('#ent-kpis')), 'no made-up filings count');
  }

  section('8. escaping');
  {
    const evil = [ent(A, "RIV_'X", 'EVIL <img src=x onerror=alert(1)> "Q" \'S\' & CO', { primary_bank: '<b>bank</b>' })];
    const s = await makeScreen({ role: 'owner', list: evil, registry: registry({ entities: [Object.assign({}, registry().entities[0], { registered_agent: '<script>x</script>', sos_file_number: "1' onmouseover='x" })] }) });
    ok(!s.doc.querySelector('#ent-live img') && !s.doc.querySelector('#ent-detail-rows b b') && !s.doc.querySelector('#ent-live script'), 'no markup from data is parsed into the page');
    ok(/EVIL <img src=x onerror=alert\(1\)> "Q" 'S' & CO/.test(s.txt('#ent-head')), 'the name shows as text');
    ok(s.$('#ent-reg-sos').value === "1' onmouseover='x" && s.$('#ent-reg-sos').getAttribute('onmouseover') === null, 'a quote cannot close an attribute');
    const escSrc = /function esc\(s\)\{[^\n]*\}/.exec(tileScript())[0];
    const esc = vm.runInNewContext('(' + escSrc + ')');
    eq(esc('&<>"\''), '&amp;&lt;&gt;&quot;&#39;', 'esc() escapes all five characters');
  }

  section('9. saving one editor keeps the other editor’s unsaved typing');
  {
    const s = await makeScreen({ role: 'owner' });
    s.$('#ent-reg-agent').value = 'New Agent Typed Co';               // typed, not saved
    s.$('#ent-ed-name').value = 'RIVERGATE HOLDINGS II LLC';
    s.$('#ent-ed-save').click(); await settle();
    ok(/Saved/.test(s.txt('#ent-ed-msg')), 'the name save landed');
    eq(s.$('#ent-ed-name').value, 'RIVERGATE HOLDINGS II LLC', 'the saved box shows the echo');
    eq(s.$('#ent-reg-agent').value, 'New Agent Typed Co', 'the unsaved registered agent is still in its box');
    eq(s.$('#ent-reg-sos').value, '0801234567', 'an untouched filing box shows the stored value');
    s.$('#ent-ed-bank').value = 'Typed Bank';                          // typed, not saved
    s.$('#ent-reg-save').click(); await settle();
    const w = writes(s).pop();
    eq(w.body, { registered_agent: 'New Agent Typed Co' }, 'the kept typing is what the filing save sends');
    eq(s.$('#ent-reg-agent').value, 'New Agent Typed Co', 'the filing box shows the echo');
    eq(s.$('#ent-ed-bank').value, 'Typed Bank', 'the unsaved bank is still in its box');
    eq(s.$('#ent-ed-name').value, 'RIVERGATE HOLDINGS II LLC', 'an untouched basics box shows the stored value');
    // switching company drops nothing into the other company's boxes
    s.$('#ent-picker').value = '1'; s.$('#ent-picker').dispatchEvent(new Event('change')); await settle();
    ok(/RIVERGATE NORTH LLC/.test(s.txt('#ent-head')), 'the picker switched company');
    eq(s.$('#ent-ed-bank').value, 'Sample Bank', 'another company shows its own stored bank, not the typed one');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('CRASH: ' + (e && e.stack || e)); process.exit(1); });
