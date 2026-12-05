'use strict';
/* W1-12 — agents.js: the Memory stub is gone, view edits are saved per person through FLState with a truthful sentence,
   a send waits for the saved conversation (TD-121), the walkthrough shows each derived company code and lets it be
   corrected before anything is created (TD-239), offline refuses before sending, and foreign frames are not answered.
   Plain node, no dependencies: agents.js runs in a fake window with a lazy fake DOM (any element asked for exists) and
   fake flApi / flAgent / flAiMemory / flEntities / flAccess / FLState / FLSetup. Nothing reaches a network.
   Run:  node tests/w1_12_agents.test.js   (exit code 1 on failure) */
const fs = require('fs'), path = require('path'), vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'agents.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// An element that answers every lookup with a child element made on demand, and keeps what was written into it.
class FakeEl {
  constructor(name, parent) {
    this.name = name || ''; this.parentNode = parent || null; this.q = {}; this.listeners = {};
    this.style = {}; this.attrs = {}; this.value = ''; this.disabled = false; this.textContent = '';
    this.inserted = []; this.lastElementChild = null; this.scrollTop = 0; this.scrollHeight = 0; this._html = '';
    const cls = new Set();
    this.classList = { add: c => cls.add(c), remove: c => cls.delete(c), contains: c => cls.has(c) };
  }
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = String(v); this.q = {}; }
  querySelector(sel) { return this.q[sel] || (this.q[sel] = new FakeEl(sel, this)); }
  querySelectorAll() { return []; }
  insertAdjacentHTML(pos, html) { this.inserted.push(String(html)); const c = new FakeEl('bubble', this); c._html = String(html); this.lastElementChild = c; }
  insertBefore(c) { c.parentNode = this; (this.kids = this.kids || []).push(c); return c; }
  appendChild(c) { c.parentNode = this; return c; }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  fire(t, ev) { (this.listeners[t] || []).forEach(fn => fn(ev || { target: this })); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] === undefined ? null : this.attrs[k]; }
  scrollIntoView() {}
  remove() {}
}

function makeWorld(opts) {
  opts = opts || {};
  const els = {};
  const listeners = {};
  const rec = { chats: [], creates: [], saves: [], locals: 0, events: [] };
  const document = {
    body: new FakeEl('body'),
    getElementById(id) { return els[id] || (els[id] = new FakeEl('#' + id)); },
    createElement() { return new FakeEl('created'); },
  };
  const win = {
    document, console, setTimeout, clearTimeout,
    location: { origin: 'https://board.example.test' },
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    scrollTo() {},
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    dispatchEvent(e) { rec.events.push(e && e.type); return true; },
    Event: class { constructor(type) { this.type = type; } },
  };
  win.window = win;
  let signedIn = opts.signedIn !== false;
  win.flApi = {
    authed: () => signedIn, authExpired: () => false,
    callX: async () => ({ ok: true, status: 200, data: [] }),   // e.g. /api/entities?include_inactive=true
  };
  const historyDelay = opts.historyDelay == null ? 40 : opts.historyDelay;
  win.flAiMemory = {
    conversations: (scope) => new Promise(r => setTimeout(() => r([{ id: 'conv-' + scope }]), historyDelay)),
    messages: async () => [{ role: 'user', content: 'EARLIER QUESTION' }, { role: 'assistant', content: 'EARLIER ANSWER' }],
  };
  win.flAgent = {
    authed: () => signedIn,
    chat: async (text, ctx, o) => { rec.chats.push({ text, conversation_id: o.conversation_id, scope: o.scope }); return Object.assign({ answer: 'ok', conversation_id: o.conversation_id || 'conv-NEW' }, opts.reply || {}); },
  };
  win.flEntities = {
    listX: async () => ({ ok: true, status: 200, data: [] }),
    createX: async (p) => { rec.creates.push(p); return { ok: true, status: 201, data: { id: 'ent-' + rec.creates.length, code: 't0a1b2c3d_' + p.code, name: p.name, parent_entity_id: null } }; },
  };
  win.flRecords = { listX: async () => ({ ok: true, status: 200, data: [] }) };
  win.flAccess = { mayCreateNow: async () => ({ ok: true, a: { kind: 'empty', mayCreate: true } }) };
  win.FLState = {
    local(k) { rec.locals++; return null; },
    load: async () => ({ value: null, source: 'none' }),
    save(key, lsKey, value) { rec.saves.push({ key, lsKey, value: JSON.parse(JSON.stringify(value)) }); },
    async saveNow(key, lsKey, value) {
      rec.saves.push({ key, lsKey, value: JSON.parse(JSON.stringify(value)) });
      if (!signedIn) return { ok: false, status: 0, local: true };
      return rec.putFail != null ? { ok: false, status: rec.putFail, local: true } : { ok: true, status: 200 };
    },
  };
  win.FLSetup = {
    areas: () => [], areaEmployee: () => null, areaHire: () => null,
    fileToDocNav() {}, activateArea: async () => ({ ok: true }), completeSetup: async () => ({ ok: true }),
    offlineRefusal: () => '',
  };
  win.TCC = { STATE: { access: { kind: 'empty', mayCreate: true } } };
  if (opts.offline) win.flOffline = { refusal: () => 'You’re offline — not saved. Nothing you change can be saved until you’re back online.' };
  const ctx = vm.createContext(win);
  vm.runInContext(SRC, ctx, { filename: 'agents.js' });
  const STATE = { tenant: { current_role: opts.role || 'owner', global_agent: { name: 'TARS', chips: [] } }, openLayer: null };
  win.Agents.init(STATE);
  return {
    win, els, rec, STATE, document,
    setSignedIn(v) { signedIn = v; },
    message(origin, data) { (listeners.message || []).forEach(fn => fn({ origin, data })); },
  };
}

async function globalSend(w, text) {
  w.els.ginput.value = text;
  await w.els.gsend.onclick();
}

async function main() {
  section('1. the Memory stub is removed; nothing claims a "memory store" or a knowledge vault');
  {
    const w = makeWorld();
    eq(typeof w.win.Agents.memory, 'undefined', 'Agents.memory is gone');
    ok(!/\bMemory\.(append|load|describe)\b/.test(SRC), 'no call into the old stub remains');
    ok(!/memQueue/.test(SRC), 'the in-page queue nothing read is gone');
    ok(!/knowledge vault|memory store \(/i.test(SRC), 'no sentence claims a memory store or vault');
  }

  section('2. view edits: saved per person through FLState under viewcfg::<layer>, with a truthful sentence');
  {
    const w = makeWorld();
    const VC = w.win.Agents.viewConfig;
    eq(VC.key('rent-roll'), 'viewcfg::rent-roll', 'the tile-state key');
    ok(/^[a-z0-9_:.\-]{1,80}$/.test(VC.key('Weird Layer/Id!')), 'any layer id becomes a key the server accepts');
    VC.apply('rent-roll', { type: 'add', target_type: 'col', target: 'late-fee', label: 'late fee' });
    eq(w.rec.saves[0], { key: 'viewcfg::rent-roll', lsKey: 'tcc_viewcfg_rent-roll', value: { ops: [{ type: 'add', target_type: 'col', target: 'late-fee', label: 'late fee' }] } },
       'the change goes through FLState (saveNow, so its answer can be told)');
    eq(VC.get('rent-roll').ops.length, 1, 'and reads back this visit');
    eq(VC.whereSaved({ ok: true, status: 200 }), 'It’s saved to your account, so it sticks on any device you sign in on', 'the account took it: it says the account');
    eq(VC.whereSaved(null), 'It’s being saved to your account', 'no answer to read: it does not claim the account has it');
    w.setSignedIn(false);
    eq(VC.whereSaved({ ok: false, status: 0, local: true }), 'It’s saved on this browser only — sign in to keep it on your account', 'signed out, it says this browser only');

    // the sentence the person reads, from the tile's chat
    const t = makeWorld({ historyDelay: 0 });
    const panel = new FakeEl('panel');
    t.win.Agents.injectLayerEmployee(panel, { id: 'rent-roll', title: 'Rent Roll', employee: { name: 'Reed', role: 'Portfolio lead', avatar: 'R' } });
    const dock = (panel.kids || []).filter(k => /empchat/.test(k.innerHTML) || /einput/.test(k.innerHTML)).pop();
    ok(!!dock, 'the chat dock was put into the tile');
    dock.querySelector('.einput input').value = 'add a late fee column';
    await dock.querySelector('.einput button').onclick();
    const said = dock.querySelector('.emsgs').inserted.join('\n');
    ok(/It’s saved to your account, so it sticks on any device you sign in on/.test(said), 'the reply says where the edit is kept: ' + said.slice(-200));
    eq(t.rec.saves.length && t.rec.saves[t.rec.saves.length - 1].key, 'viewcfg::rent-roll', 'and it was saved under the tile-state key');
  }

  section('2b. S-2: the sentence follows what the save actually did — a refused PUT is not called "saved to your account"');
  {
    async function say(opts, text, putFail) {
      const t = makeWorld(Object.assign({ historyDelay: 0 }, opts));
      t.rec.putFail = putFail;
      const panel = new FakeEl('panel');
      t.win.Agents.injectLayerEmployee(panel, { id: 'rent-roll', title: 'Rent Roll', employee: { name: 'Reed', role: 'Portfolio lead', avatar: 'R' } });
      const dock = (panel.kids || []).pop();
      dock.querySelector('.einput input').value = text;
      await dock.querySelector('.einput button').onclick();
      return dock.querySelector('.emsgs').inserted.join('\n');
    }
    const bad = await say({}, 'add a late fee column', 503);
    ok(!/It’s saved to your account|sticks on any device/.test(bad), 'a refused save never claims the account has it: ' + bad.slice(-260));
    ok(/It isn’t saved to your account \(the server answered 503\), so it lasts only until this page is reloaded — say it again in a moment to keep it/.test(bad),
       'it says what happened, in plain words');
    const gone = await say({}, 'add a late fee column', 0);
    ok(/It isn’t saved to your account \(the server couldn’t be reached\)/.test(gone), 'an unreachable server is said as such');
    const out = await say({ signedIn: false }, 'add a late fee column');
    ok(/It’s saved on this browser only — sign in to keep it on your account/.test(out), 'signed out: this browser only');
    const und = await say({}, 'undo', 503);
    ok(/Nothing to undo/.test(und), 'undo with nothing to undo still answers');
  }

  section('3. canEdit follows the role the board holds (the server\'s for a real account)');
  {
    const cases = [['owner', true], ['member', true], ['unknown', true], ['admin', true], ['viewer', false], ['field', false]];
    cases.forEach(([role, want]) => {
      const w = makeWorld({ role });
      eq(w.win.Agents.viewConfig.canEdit(), want, 'role ' + role);
    });
  }

  section('4. TD-121: a message sent while the saved conversation loads waits for it and continues that thread');
  {
    const w = makeWorld({ historyDelay: 60 });
    w.win.Agents.openGlobal();               // starts loading the saved 'all' thread
    await globalSend(w, 'What needs me today?');   // sent at once, before the load answers
    eq(w.rec.chats.length, 1, 'one message went to the advisor');
    eq(w.rec.chats[0].conversation_id, 'conv-all', 'it continued the saved thread (no second thread opened)');
    const html = w.els.gmsgs.inserted.join('\n');
    ok(html.indexOf('EARLIER QUESTION') > -1 && html.indexOf('EARLIER QUESTION') < html.indexOf('What needs me today?'),
       'the saved conversation is on screen before the new message');

    // a tile's employee chat, sent (from a chip) before its dock was ever opened
    const t = makeWorld({ historyDelay: 60 });
    const panel = new FakeEl('panel');
    t.win.Agents.injectLayerEmployee(panel, { id: 'rent-roll', title: 'Rent Roll', employee: { name: 'Reed', role: 'Portfolio lead', avatar: 'R' } });
    const dock = (panel.kids || []).pop();
    dock.querySelector('.einput input').value = 'What is late this month?';
    await dock.querySelector('.einput button').onclick();
    eq(t.rec.chats.length, 1, 'one message went to the area advisor');
    eq([t.rec.chats[0].conversation_id, t.rec.chats[0].scope], ['conv-rent-roll', 'rent-roll'], 'it continued the tile\'s saved thread');
    const th = dock.querySelector('.emsgs').inserted.join('\n');
    ok(th.indexOf('EARLIER QUESTION') > -1 && th.indexOf('EARLIER QUESTION') < th.indexOf('What is late this month?'), 'history first, then the new message');

    // signed out: no wait, the honest fallback answers
    const s = makeWorld({ signedIn: false });
    s.win.Agents.openGlobal();
    await globalSend(s, 'hello');
    eq(s.rec.chats.length, 0, 'signed out, nothing goes to the advisor');
    ok(s.els.gmsgs.inserted.some(h => /emsg u/.test(h)), 'the message is still shown');
  }

  section('5. TD-239: the walkthrough shows each derived code and lets it be corrected before anything is created');
  {
    const w = makeWorld();
    w.win.Agents.openGlobal();
    await globalSend(w, 'Set up my business & entities');
    const b = w.els.gmsgs.lastElementChild;
    ok(b && /su-biz-go/.test(b.innerHTML), 'the setup form is shown');
    const biz = b.querySelector('#su-biz'), box = b.querySelector('#su-codes'), go = b.querySelector('#su-biz-go');
    biz.value = 'Rivergate Holdings LLC';
    biz.fire('input');
    ok(/value="RIVERGATE_HOLDINGS_LLC"/.test(box.innerHTML), 'the derived code is shown in an editable box: ' + box.innerHTML.slice(0, 160));
    ok(/correct it here, before saving/.test(box.innerHTML), 'with words that say it can be corrected now');
    // the person corrects it
    const codeBox = new FakeEl('input.su-code'); codeBox.classList.add('su-code'); codeBox.setAttribute('data-i', '0'); codeBox.value = 'riv hold';
    b.fire('input', { target: codeBox });
    ok(/value="RIVERGATE_HOLDINGS_LLC"/.test(box.innerHTML), 'typing a correction does not redraw the boxes (focus and caret stay)');
    ok(/correct it here, before saving/.test(box.querySelector('.su-code-warn').innerHTML), 'only the notes are redrawn');
    await go.onclick();
    eq(w.rec.creates.length, 1, 'one company was created');
    eq(w.rec.creates[0] && w.rec.creates[0].code, 'RIV_HOLD', 'with the corrected code, cleaned to the code shape');
    eq(w.rec.creates[0] && w.rec.creates[0].name, 'Rivergate Holdings LLC', 'and the typed name');
    // PG4: no bank is asked here, so it is sent blank (left out, the server would fill in its own default)
    eq(w.rec.creates[0] && w.rec.creates[0].primary_bank, '', 'and no guessed bank (primary_bank sent blank)');

    // a correction cleared goes back to the suggested code
    const w2 = makeWorld();
    w2.win.Agents.openGlobal();
    await globalSend(w2, 'Set up my business & entities');
    const b2 = w2.els.gmsgs.lastElementChild, biz2 = b2.querySelector('#su-biz');
    biz2.value = 'Rivergate Mabank LLC'; biz2.fire('input');
    const cb2 = new FakeEl('input.su-code'); cb2.classList.add('su-code'); cb2.setAttribute('data-i', '0');
    cb2.value = '%%%'; b2.fire('input', { target: cb2 });        // nothing usable: the suggestion stands
    await b2.querySelector('#su-biz-go').onclick();
    eq(w2.rec.creates[0] && w2.rec.creates[0].code, 'RIVERGATE_MABANK_LLC', 'a code with no letters or digits falls back to the suggested code');

    // what the person typed is escaped wherever it is shown
    const w3 = makeWorld();
    w3.win.Agents.openGlobal();
    await globalSend(w3, 'Set up my business & entities');
    const b3 = w3.els.gmsgs.lastElementChild, biz3 = b3.querySelector('#su-biz'), box3 = b3.querySelector('#su-codes');
    biz3.value = 'Evil"><img src=x onerror=alert(1)> LLC'; biz3.fire('input');
    ok(box3.innerHTML.indexOf('<img') === -1, 'a typed name never becomes markup in the preview');
    const cb3 = new FakeEl('input.su-code'); cb3.classList.add('su-code'); cb3.setAttribute('data-i', '0');
    cb3.value = '"><b>x'; b3.fire('input', { target: cb3 });
    biz3.fire('input');   // full redraw: the box shows the raw typed code
    ok(box3.innerHTML.indexOf('"><b>') === -1 && box3.innerHTML.indexOf('&quot;&gt;&lt;b&gt;x') > -1, 'a typed code is escaped inside the box value');
  }

  section('6. offline: the walkthrough refuses before anything is sent');
  {
    const w = makeWorld({ offline: true });
    w.win.Agents.openGlobal();
    await globalSend(w, 'Set up my business & entities');
    const b = w.els.gmsgs.lastElementChild, biz = b.querySelector('#su-biz');
    biz.value = 'Rivergate Holdings LLC'; biz.fire('input');
    await b.querySelector('#su-biz-go').onclick();
    eq(w.rec.creates.length, 0, 'nothing was created');
    ok(/You’re offline — not saved/.test(b.querySelector('#su-biz-msg').innerHTML), 'and the form says so');
  }

  section('7. the hire step says what is true: no billing, the server decides');
  {
    const w = makeWorld();
    w.win.FLSetup.areas = () => [{ id: 'legal', label: 'Legal', employee: { name: 'Dean', role: 'Legal lead' }, active: false, hire: null }];
    w.win.Agents.openGlobal();
    await globalSend(w, 'Hire or skip an employee');
    const b = w.els.gmsgs.lastElementChild;
    ok(/Nothing is billed — billing for employees isn’t turned on/.test(b.innerHTML), 'the hire step says billing is off');
    ok(!/L0 advisor|Billing soon/.test(b.innerHTML), 'the old untrue sentence is gone');
  }

  section('8. a view-config request from a foreign frame is not answered');
  {
    const w = makeWorld();
    w.STATE.openLayer = 'rent-roll';
    const before = w.rec.locals;
    w.message('https://evil.example', { type: 'tcc:viewcfg:request' });
    eq(w.rec.locals, before, 'a foreign origin gets nothing');
    w.message('https://board.example.test', { type: 'tcc:viewcfg:request' });
    ok(w.rec.locals > before, 'this site\'s tile is answered');
  }

  section('9. W3-INT fix RC-5: a chat turn that drafted something tells the board to re-read the approval badge');
  {
    const g = makeWorld({ historyDelay: 0, reply: { answer: 'I drafted a vendor record for your OK.', proposals: [{ id: 'p1', tool: 'propose_admin_record' }], drafts_created: 1 } });
    g.win.Agents.openGlobal();
    await globalSend(g, 'file the plumber as a vendor');
    eq(g.rec.events, ['tcc:approvals-changed'], 'the global chat sends tcc:approvals-changed once');
    const t = makeWorld({ historyDelay: 0, reply: { answer: 'Drafted.', proposals: [{ id: 'p2' }] } });
    const panel = new FakeEl('panel');
    t.win.Agents.injectLayerEmployee(panel, { id: 'rent-roll', title: 'Rent Roll', employee: { name: 'Reed', role: 'Portfolio lead', avatar: 'R' } });
    const dock = (panel.kids || []).pop();
    dock.querySelector('.einput input').value = 'note the late fee policy';
    await dock.querySelector('.einput button').onclick();
    eq(t.rec.events, ['tcc:approvals-changed'], 'a tile chat does too');
    const n = makeWorld({ historyDelay: 0, reply: { answer: 'Nothing to draft.', proposals: [] } });
    n.win.Agents.openGlobal();
    await globalSend(n, 'what is due?');
    eq(n.rec.events, [], 'no proposals: no event');
  }

  section('10. W3-INT fix RC-7: a usage-cap refusal does not get the "ask something narrower" note');
  {
    const cap = makeWorld({ historyDelay: 0, reply: { answer: 'This account has reached its AI usage limit. Try again after the limit resets.', truncated: true, truncation_reason: 'usage_cap' } });
    cap.win.Agents.openGlobal();
    await globalSend(cap, 'hello');
    const replies = (w) => Object.keys(w.els).filter((k) => /^gpend-/.test(k)).map((k) => w.els[k].innerHTML).join('\n');
    const ch = replies(cap);
    ok(/reached its AI usage limit/.test(ch), 'the server\'s own answer is shown');
    ok(!/ask something narrower/.test(ch), 'and no per-request budget note: ' + ch.slice(-200));
    const bud = makeWorld({ historyDelay: 0, reply: { answer: 'Partial answer.', truncated: true, truncation_reason: 'cost_cap' } });
    bud.win.Agents.openGlobal();
    await globalSend(bud, 'hello');
    ok(/ask something narrower/.test(replies(bud)), 'a per-request budget stop keeps the note');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.log('  CRASH: ' + (e && e.stack || e)); process.exit(1); });
