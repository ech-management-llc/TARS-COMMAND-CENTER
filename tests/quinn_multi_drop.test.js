'use strict';
/* Quinn's drop box takes many papers at once (shared/quinn.js). Plain node: node tests/quinn_multi_drop.test.js
   Every dropped file is uploaded, two are read at a time, each keeps its own line, a locked paper says so, a
   too-fast refusal tries again, one failure never stops the rest, and names are escaped. Made-up data only. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { createDocument } = require('./mini_dom');
const SRC = fs.readFileSync(path.join(__dirname, '../shared/quinn.js'), 'utf8');
let passed = 0, failed = 0;
const ok = (c, m) => { if (c) passed++; else { failed++; console.log('  FAIL: ' + m); } };
const settle = async (n) => { for (let i = 0; i < (n || 60); i++) await new Promise((r) => setImmediate(r)); };

function make(answers) {
  const doc = createDocument('<div id="q"></div>'), up = [], seen = {}, waits = [], on = {}, asked = [], files = [];
  let now = 0, most = 0;
  const win = { document: doc, console, Promise, setImmediate, clearTimeout, URL, Object, Array, String, Number, Date, JSON,
    Math, RegExp, encodeURIComponent, Error, isNaN, isFinite, DataView, Uint8Array, TextDecoder, File, Blob, DecompressionStream,
    addEventListener: (k, f) => { on[k] = f; }, confirm: (q) => { asked.push(q); return answers.confirm !== false; },
    setTimeout: (f, ms) => { waits.push(ms); setImmediate(f); },
    location: { origin: 'https://board.test', href: 'https://board.test/', search: '', hash: '' } };
  win.window = win; win.top = win; win.parent = win;
  win.flApi = { authed: () => true, callX: () => Promise.resolve({ ok: false, status: 0 }) };
  win.flDocuments = { upload: (f, m) => { up.push(f.name); files.push([f, m]); return Promise.resolve(f.bad || { ok: true, status: 201, data: { id: f.name } }); } };
  win.flQuinn = { employees: () => Promise.resolve({ ok: true, data: [{ key: 'quinn', hired: true }] }),
    pending: () => Promise.resolve({ ok: true, data: [] }),
    intake: async (id) => { now++; most = Math.max(most, now); await settle(3); now--;
      const a = answers[id] || [{ ok: true, status: 201, data: { status: 'pending' } }]; seen[id] = (seen[id] || 0) + 1;
      if (a === 'throw') throw new Error('x'); return a[Math.min(seen[id], a.length) - 1]; } };
  vm.createContext(win); vm.runInContext(SRC, win);
  const host = doc.getElementById('q');
  return { win, host, up, seen, waits, on, asked, files, most: () => most, say: () => host.querySelector('#q_dropmsg').textContent.replace(/\s+/g, ' ') };
}
const drop = (t, files) => { const e = { type: 'drop', preventDefault() {}, dataTransfer: { files } }; const d = t.host.querySelector('#q_drop');
  const { Event } = require('./mini_dom'); const ev = new Event('drop', { bubbles: true }); ev.dataTransfer = e.dataTransfer; d.dispatchEvent(ev); };

(async () => {
  const slow = { ok: false, status: 429, data: { detail: 'slow down' } }, good = { ok: true, status: 201, data: { status: 'pending' } };
  const t = make({ 'ask.pdf': [{ ok: true, data: { status: 'needs_input' } }], 'id.jpg': [{ ok: false, status: 401, data: { detail: { error: 'step_up_required' } } }],
    'fast.pdf': [slow, good], 'boom.pdf': 'throw', 'odd.xyz': [{ ok: false, status: 415, data: { detail: 'cannot read this' } }] });
  t.win.FLQuinn.mount(t.host, {}); await settle();
  ok(t.host.querySelector('#q_file').hasAttribute('multiple'), 'the file chooser takes many');
  const names = ['a.pdf', 'ask.pdf', 'id.jpg', 'fast.pdf', 'boom.pdf', 'odd.xyz', '<b>x</b>.pdf'];
  drop(t, names.map((name) => ({ name })).concat([{ name: 'big.pdf', bad: { ok: false, status: 413, data: { detail: 'file exceeds 25 MB limit' } } }]));
  await settle(400);
  const w = t.say();
  ok(t.up.length === 8, 'all eight were uploaded: ' + t.up.length);
  ok(t.most() === 2, 'two are read at a time: ' + t.most());
  ok(/All 8 papers handled/.test(w), 'the count is said: ' + w);
  ok(/a\.pdf: proposal ready/.test(w), 'a ready paper');
  ok(/ask\.pdf: Quinn needs your call/.test(w), 'a paper that needs the person');
  ok(/id\.jpg: saved and locked as a private paper/.test(w), 'a locked paper is not called a failure');
  ok(/fast\.pdf: proposal ready/.test(w) && t.seen['fast.pdf'] === 2 && t.waits.indexOf(15000) >= 0, 'too fast waits and tries again');
  ok(/boom\.pdf: something went wrong/.test(w), 'a crash is said on its own line');
  ok(/odd\.xyz: saved, but cannot read this/.test(w), 'an unreadable type says why');
  ok(/big\.pdf: not saved \(file exceeds 25 MB limit\)/.test(w), 'a refused upload says why');
  ok(!t.host.querySelector('#q_dropmsg b') && w.indexOf('<b>x</b>.pdf') >= 0, 'names are escaped');
  drop(t, [{ name: 'later.pdf' }]); await settle(100);
  ok(/later\.pdf: proposal ready/.test(t.say()) && !/ask\.pdf/.test(t.say()), 'the next drop starts a fresh list');

  // zips and folders
  const zlib = require('zlib');
  function zip(entries, o) { const L = [], C = []; let at = 0;
    entries.forEach(([name, body, x]) => { x = x || {}; body = Buffer.from(body); const d = x.store ? body : zlib.deflateRawSync(body), nm = Buffer.from(name), h = Buffer.alloc(30), c = Buffer.alloc(46);
      h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(nm.length, 26); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(x.locked ? 1 : 0, 8); c.writeUInt16LE(x.store ? 0 : 8, 10);
      c.writeUInt32LE(d.length, 20); c.writeUInt32LE(x.claim === undefined ? body.length : x.claim, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(at, 42);
      L.push(h, nm, d); C.push(c, nm); at += 30 + nm.length + d.length; });
    const cd = Buffer.concat(C), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(entries.length, 8); e.writeUInt16LE(entries.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
    return Buffer.concat(L.concat([cd, e])); }
  const wait = async (t) => { for (let i = 0; i < 200 && !/handled|Nothing was/.test(t.say()); i++) await new Promise((r) => setTimeout(r, 10)); };
  {
    const z = make({}); z.win.FLQuinn.mount(z.host, {}); await settle();
    const inner = zip([['deep note.txt', 'rent is 900']]);
    drop(z, [new File([zip([['Loans/', '', { store: 1 }], ['Loans/note.pdf', '%PDF-1 ' + 'a'.repeat(5000)], ['Loans\\back.jpg', 'x', { store: 1 }], ['__MACOSX/._note.pdf', 'junk'], ['.DS_Store', 'junk'],
      ['secret.pdf', 'x', { locked: true }], ['bomb.pdf', 'a'.repeat(90000), { claim: 10 }], ['huge.pdf', 'x', { claim: 30 * 1048576 }], ['more.zip', inner]])], 'closing.zip'), new File(['nope'], 'broken.zip'), new File([zip([])], 'none.zip')]);
    await settle(50); await wait(z); const s = z.say();
    ok(z.up.slice().sort().join() === 'back.jpg,deep note.txt,note.pdf', 'every good paper goes in, system litter does not: ' + z.up);
    const by = (n) => z.files.find((x) => x[0].name === n);
    ok((await by('note.pdf')[0].text()).length === 5007 && by('note.pdf')[0].type === 'application/pdf' && by('deep note.txt')[0].type === 'text/plain', 'unpacked whole, with its type');
    ok(/from closing\.zip/.test(by('note.pdf')[1].notes) && /closing\.zip \/ more\.zip/.test(by('deep note.txt')[1].notes), 'where it came from is kept');
    ok(/secret\.pdf \(closing\.zip\): not saved \(it is locked with a password\)/.test(s), 'a locked paper: ' + s);
    ok(/bomb\.pdf \(closing\.zip\): not saved \(it is damaged\)/.test(s), 'one that grows past its claim is stopped');
    ok(/huge\.pdf \(closing\.zip\): not saved \(it is over 25 MB\)/.test(s), 'an oversize one');
    ok(/broken\.zip: not saved \(this zip is damaged/.test(s) && /none\.zip: not saved \(nothing is in this zip\)/.test(s), 'bad and empty zips');
  }
  {
    const big = Array.from({ length: 120 }, (_, i) => new File(['x'], 'p' + i + '.pdf'));
    const b = make({}); b.win.FLQuinn.mount(b.host, {}); await settle(); drop(b, big); await settle(20);
    const e = { preventDefault() { this.held = true; } }; b.on.beforeunload(e); ok(e.held, 'leaving mid-way asks first');
    await settle(2500); await wait(b);
    ok(b.up.length === 120 && /120 papers/.test(b.asked[0]) && /All 120 papers handled: 120 ready/.test(b.say()) && /and 60 more/.test(b.say()), 'a big drop asks once and finishes: ' + b.up.length);
    const no = make({ confirm: false }); no.win.FLQuinn.mount(no.host, {}); await settle(); drop(no, big); await settle(40);
    ok(no.up.length === 0 && /Nothing was saved/.test(no.say()), 'saying no reads nothing');
    const st = make({}); st.win.FLQuinn.mount(st.host, {}); await settle(); drop(st, big.slice(0, 20)); await settle(6); const q = st.host.querySelector('#q_stop'); ok(!!q, 'a stop button');
    if (q) { q.click(); await settle(200); ok(st.up.length < 20 && /stopped, not saved/.test(st.say()), 'stop keeps the rest out: ' + st.up.length); }
  }
  {
    const f = make({}); f.win.FLQuinn.mount(f.host, {}); await settle(); const file = (n) => ({ isFile: true, name: n, fullPath: '/Tax/' + n, file: (g) => g(new File(['x'], n)) });
    const kids = [[file('a.pdf'), file('.hidden')], [file('b.pdf')], []]; const dir = { isDirectory: true, name: 'Tax', fullPath: '/Tax', createReader: () => ({ readEntries: (g) => g(kids.shift()) }) };
    const ev = new (require('./mini_dom').Event)('drop', { bubbles: true }); ev.dataTransfer = { files: [], items: [{ webkitGetAsEntry: () => dir }] }; f.host.querySelector('#q_drop').dispatchEvent(ev); await settle(100);
    ok(JSON.stringify(f.up) === '["a.pdf","b.pdf"]', 'a dropped folder is opened to the end: ' + f.up);
  }
  console.log(passed + ' passed, ' + failed + ' failed'); process.exit(failed ? 1 : 0);
})();
