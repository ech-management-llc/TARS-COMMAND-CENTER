'use strict';
/* W1-14 — behaviour of the purged tiles, run (not grepped). Plain node, no dependencies.
   Run:  node tests/w1_14_behaviour.test.js   (exit code 1 on failure)

   Each tile's own script is lifted out of its HTML and run in a vm context with a small fake DOM.
   Made-up data only (the fictitious "Rivergate" set).

     1. Build & Renovate — two budgets for two properties both stay in the shared estimate list; the
        last one sent is the active one; sending again for the same property replaces only that one.
     2. Deal Analyzer — the old made-up $95,000 / $1,235 seed saved by an earlier build is dropped
        (empty verdict); a price typed under this build stays; with no price or rent the published
        analysis is marked not ready (the Decider cannot load an earlier deal); the benchmark ranks
        properties that carry a cash-flow figure and otherwise says the comparison is not connected.
     3. Deal Decider — a not-ready analysis carries nothing in and no deal id; the entity picker lists
        active companies only, keeps a saved draft's code, and primes it before the list loads.
     4. Lender Packet — an empty box is not a zero: nothing shows until typed; the cap rate needs the
        operating costs (a typed 0 counts); the ask needs price and after-reno value.
     5. Tile settings — save under the generic default owner drops the earlier default owner's copy
        from storage and from the server payload, and a reload reads the new value; a device holding
        a stale earlier-owner copy drops it when the server copy no longer has it. */
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(a === b, msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }
const tick = () => new Promise(r => setImmediate(r));
async function settle(n) { for (let i = 0; i < (n || 8); i++) await tick(); }

// the inline <script> block of a tile that contains `marker`
function inlineScript(rel, marker) {
  const html = read(rel), re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) { if (m[1].indexOf(marker) >= 0) return m[1]; }
  throw new Error('no inline script with ' + marker + ' in ' + rel);
}
// one top-level function's source, by its indentation (the closing brace sits at the same indent)
function fnSource(src, name) {
  const lines = src.split('\n');
  const i = lines.findIndex(l => new RegExp('^(\\s*)function ' + name + '\\(').test(l));
  if (i < 0) throw new Error('no function ' + name);
  const indent = /^(\s*)/.exec(lines[i])[1];
  if (/\}\s*$/.test(lines[i]) && lines[i].split('{').length === lines[i].split('}').length) return lines[i];
  for (let j = i + 1; j < lines.length; j++) { if (lines[j] === indent + '}') return lines.slice(i, j + 1).join('\n'); }
  throw new Error('no end for function ' + name);
}

class FakeStorage {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { const k = Array.from(this.m.keys())[i]; return k === undefined ? null : k; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(k); }
}
function fakeEl(id) {
  const el = {
    id: id || '', value: '', textContent: '', innerHTML: '', className: '', style: {}, handlers: {},
    childNodes: [{ nodeValue: '' }], options: [], parentNode: null, firstChild: null,
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener(t, f) { (this.handlers[t] = this.handlers[t] || []).push(f); },
    fire(t, ev) { (this.handlers[t] || []).forEach(f => f(Object.assign({ target: this }, ev || {}))); },
    getAttribute(a) { return this.attrs ? (this.attrs[a] === undefined ? null : this.attrs[a]) : null; },
    appendChild(c) { return c; }, insertBefore() {}, focus() {},
    // the setbar and the settings card wire [data-fls] elements: parse them out of innerHTML
    querySelectorAll(sel) {
      if (sel !== '[data-fls]') return [];
      if (this._wiredHtml !== this.innerHTML) {
        this._wiredHtml = this.innerHTML;
        this._wired = (this.innerHTML.match(/data-fls="([^"]+)"/g) || []).map(a => {
          const e = fakeEl(); e.attrs = { 'data-fls': /"([^"]+)"/.exec(a)[1] }; return e;
        });
      }
      return this._wired;
    }
  };
  return el;
}
function fakeSelect(id) {
  const sel = fakeEl(id);
  sel.options = [{ value: '', textContent: '—' }];
  let v = '';
  Object.defineProperty(sel, 'value', {
    get() { return v; },
    set(x) { v = sel.options.some(o => o.value === String(x)) ? String(x) : ''; }
  });
  sel.remove = function (i) { sel.options.splice(i, 1); if (!sel.options.some(o => o.value === v)) v = ''; };
  sel.appendChild = function (o) { sel.options.push(o); return o; };
  return sel;
}
function fakeDoc(special) {
  const els = new Map();
  const doc = {
    els,
    getElementById(id) {
      if (!els.has(id)) els.set(id, (special && special[id]) ? special[id](id) : fakeEl(id));
      return els.get(id);
    },
    querySelectorAll() { return []; }, querySelector() { return null; },
    createElement() { return fakeEl(); }, addEventListener() {},
    head: fakeEl(), body: fakeEl()
  };
  return doc;
}
function makeWin(doc, storage, extra) {
  const win = Object.assign({ document: doc, localStorage: storage, setTimeout, clearTimeout, console,
    Promise, Date, Math, JSON, Number, String, Object, Array, isFinite, isNaN, parseInt }, extra || {});
  win.window = win;
  win.parent = win;
  return vm.createContext(win);
}

(async function () {
  // ── 1. Build & Renovate ─────────────────────────────────────────────
  section('1. Build & Renovate — one estimate per property');
  {
    const src = inlineScript('layers/build-renovate/artifact/index.html', 'sendEstimate');
    const doc = fakeDoc(), st = new FakeStorage();
    const ctx = makeWin(doc, st, {
      fetch: () => Promise.reject(new Error('offline')),
      FLIngest: { request: () => Promise.resolve({ rows: [] }), stamp: () => '' }
    });
    vm.runInContext(src, ctx, { filename: 'build-renovate.js' });
    await settle();
    function send(prop, budget) {
      doc.getElementById('br-prop').value = prop;
      doc.getElementById('br-budget').value = budget;
      doc.getElementById('br-send').fire('click');
    }
    const stored = () => JSON.parse(st.getItem('fl_reno_estimate_v1'));
    send('12 Rivergate Way', '20000');
    send('40 Elm Bend', '30000');
    let ests = stored().estimates;
    eq(ests.length, 2, 'two properties, two estimates kept');
    eq(ests.map(e => e.property).join(' | '), '12 Rivergate Way | 40 Elm Bend', 'both properties are in the list');
    eq(ests.map(e => e.total).join(','), '20000,30000', 'each keeps its own budget');
    eq(ests.filter(e => e.active).map(e => e.property).join(','), '40 Elm Bend', 'only the last one sent is active');
    ok(ests[0].id !== ests[1].id, 'the ids differ: ' + ests.map(e => e.id).join(', '));
    send('12 Rivergate Way', '25000');
    ests = stored().estimates;
    eq(ests.length, 2, 'sending again for the same property replaces only that property\'s estimate');
    eq(ests.find(e => e.property === '12 Rivergate Way').total, 25000, 'with the new budget');
    eq(ests.filter(e => e.active).map(e => e.property).join(','), '12 Rivergate Way', 'and it becomes the active one');
    send('', '5000');
    send('', '6000');
    eq(stored().estimates.length, 4, 'with no property typed each send is its own entry');
    doc.getElementById('br-budget').value = '';
    doc.getElementById('br-prop').value = 'Somewhere';
    doc.getElementById('br-send').fire('click');
    eq(stored().estimates.length, 4, 'an empty budget sends nothing');
    ok(/Enter your budget total first/.test(doc.getElementById('budgetnote').textContent), 'and says so');
  }

  // ── 2. Deal Analyzer ────────────────────────────────────────────────
  section('2. Deal Analyzer');
  const anaSrc = inlineScript('layers/deal-analyzer/artifact/index.html', 'Deal Analyzer engine');
  async function bootAnalyzer(seed, opts) {
    const st = new FakeStorage(), doc = fakeDoc();
    Object.keys(seed || {}).forEach(k => st.setItem(k, JSON.stringify(seed[k])));
    const extra = {};
    if (opts && opts.props) {
      extra.flApi = { authed: () => true };
      extra.flProperties = { list: () => Promise.resolve(opts.props) };
    }
    const ctx = makeWin(doc, st, extra);
    vm.runInContext(anaSrc, ctx, { filename: 'deal-analyzer.js' });
    await settle();
    const get = k => JSON.parse(st.getItem(k));
    return { doc, st, get, text: id => doc.getElementById(id).textContent, html: id => doc.getElementById(id).innerHTML };
  }
  {
    // the shape an earlier build saved for everyone who opened the tile
    const a = await bootAnalyzer({ fl_analyzer_assumptions_v1: { price: 95000, rent: 1235, rehab: 0, downPct: 50, address: '', source: '' } });
    eq(a.text('ana-verdict-title'), 'Enter a price and the rent to see the numbers', 'the old $95,000 / $1,235 seed shows the empty verdict');
    eq(a.get('fl_analyzer_assumptions_v1').price, null, 'and the saved price is cleared');
    eq(a.get('fl_analyzer_assumptions_v1').rent, null, 'and the saved rent is cleared');
    eq(a.get('fl_analyzer_assumptions_v1').schema, 2, 'the saved copy now carries the schema mark');
  }
  {
    const a = await bootAnalyzer({ fl_analyzer_assumptions_v1: { price: 95000, rent: null, address: '12 Rivergate Way' } });
    eq(a.get('fl_analyzer_assumptions_v1').price, null, 'the seed is cleared even when a carried address was saved with it');
  }
  {
    const a = await bootAnalyzer({ fl_analyzer_assumptions_v1: { price: 95000, rent: 1500, schema: 2 } });
    eq(a.get('fl_analyzer_assumptions_v1').price, 95000, 'a price typed under this build (schema 2) is kept');
    ok(a.text('ana-verdict-title') !== 'Enter a price and the rent to see the numbers', 'and the verdict renders');
  }
  {
    const prev = { address: '12 Rivergate Way', price: 120000, rentMonthly: 1500, deal_id: 'deal-A', ready: true, verdict: 'good' };
    const a = await bootAnalyzer({ fl_deal_analysis_v1: prev, fl_analyzer_assumptions_v1: { price: null, rent: null, schema: 2 } });
    const rec = a.get('fl_deal_analysis_v1');
    eq(rec.ready, false, 'with no price or rent the published analysis is marked not ready');
    eq(rec.price, undefined, 'and carries no numbers from the earlier deal');
    ok(rec.deal_id !== 'deal-A', 'and not the earlier deal id');
  }
  {
    const a = await bootAnalyzer({ fl_analyzer_assumptions_v1: { price: 100000, rent: 1500, schema: 2 } });
    eq(a.get('fl_deal_analysis_v1').ready, true, 'a scored deal is published as ready');
    ok(a.get('fl_deal_analysis_v1').price === 100000, 'with its own numbers');
  }
  {
    const props = [{ address: '12 Rivergate Way', details: {} }, { address: '40 Elm Bend' }];
    const a = await bootAnalyzer({ fl_analyzer_assumptions_v1: { price: 100000, rent: 1500, schema: 2 } }, { props });
    ok(/^Cash-flow comparison is not connected yet\. You have 2 properties on file/.test(a.html('ana-rank')),
      'properties with no cash-flow figure: the comparison says it is not connected: ' + a.html('ana-rank'));
    ok(!/none has a monthly cash flow figure/.test(a.html('ana-rank')), 'and never tells the person a figure is missing');
    eq(a.html('ana-portfolio'), '', 'nothing is ranked');
  }
  {
    const props = [
      { address: '12 Rivergate Way', details: { monthly_cash_flow: 900 } },
      { address: '40 Elm Bend', details: { monthly_cash_flow: -50 } },
      { address: '7 Birch Row', details: { monthly_cash_flow: '' } },
      { address: '9 Cedar Hollow', details: { monthly_cash_flow: 'n/a' } }
    ];
    const a = await bootAnalyzer({ fl_analyzer_assumptions_v1: { price: 100000, rent: 1500, schema: 2, address: 'New Rivergate deal' } }, { props });
    const rows = (a.html('ana-portfolio').match(/<span class="row-name">([^<]*)<\/span>/g) || []).map(r => r.replace(/<[^>]+>/g, ''));
    eq(rows.length, 3, 'only properties with a real cash-flow figure are ranked, plus this deal');
    eq(rows[0], '12 Rivergate Way', 'highest cash flow first');
    eq(rows[rows.length - 1], '40 Elm Bend', 'lowest last');
    ok(/this deal/.test(rows[1]), 'this deal sits between them: ' + rows[1]);
    ok(/Rank: 2 of 3 by monthly cash flow/.test(a.html('ana-rank')), 'rank line: ' + a.html('ana-rank'));
  }
  {
    const a = await bootAnalyzer({ fl_analyzer_assumptions_v1: { price: 100000, rent: 1500, schema: 2 } }, { props: [] });
    ok(/You have none on file yet/.test(a.html('ana-rank')), 'an account with no properties is told so');
  }

  // ── 3. Deal Decider ─────────────────────────────────────────────────
  section('3. Deal Decider');
  const scrSrc = inlineScript('layers/deal-screener/artifact/index.html', 'function analyzerCarry');
  {
    const doc = fakeDoc({ entity: fakeSelect });
    const ctx = makeWin(doc, new FakeStorage());
    vm.runInContext([fnSource(scrSrc, 'fillEntities'), fnSource(scrSrc, 'primeEntity')].join('\n'), ctx);
    const sel = doc.getElementById('entity');
    ctx.fillEntities([{ code: 'RG1', name: 'Rivergate Holdings' }, { code: 'OLD', name: 'Closed Co', active: false }, { name: 'no code' }, null]);
    eq(sel.options.map(o => o.value).join(','), ',RG1', 'active companies only (inactive and code-less skipped), after the empty choice');
    eq(sel.options[1].textContent, 'RG1 · Rivergate Holdings', 'option text names the company');
    ctx.primeEntity('RG9');
    eq(sel.options.map(o => o.value).join(','), ',RG1,RG9', 'a saved draft\'s code is primed before the list loads');
    sel.value = 'RG9';
    ctx.fillEntities([{ code: 'RG1', name: 'Rivergate Holdings' }]);
    eq(sel.value, 'RG9', 'reloading the list keeps the draft\'s company selected');
    eq(sel.options[sel.options.length - 1].textContent, 'RG9 (from your saved draft)', 'and labels it as from the draft');
    ctx.primeEntity('RG1');
    eq(sel.options.filter(o => o.value === 'RG1').length, 1, 'priming a code already listed adds nothing');
    ctx.fillEntities([]);
    eq(sel.value, 'RG9', 'an empty list still keeps the draft\'s company');
  }
  {
    // analyzerCarry with a not-ready record
    function runCarry(rec) {
      const st = new FakeStorage(); st.setItem('fl_deal_analysis_v1', JSON.stringify(rec));
      const doc = fakeDoc();
      const ctx = makeWin(doc, st);
      vm.runInContext('var DEAL_ID=null, __hadSavedDeal=false, APPLIED=null; function compute(){}\n' +
        fnSource(scrSrc, 'applyAnalysis') + '\n' + fnSource(scrSrc, 'analyzerCarry') + '\nanalyzerCarry();', ctx);
      return { ctx, doc };
    }
    let r = runCarry({ ready: false, deal_id: 'deal-A', address: '12 Rivergate Way' });
    eq(vm.runInContext('DEAL_ID', r.ctx), null, 'a not-ready analysis does not adopt its deal id (no decision is patched onto it)');
    eq(r.doc.getElementById('purchase').value, '', 'and fills nothing in');
    eq(r.doc.getElementById('analyzer-carry').style.display, undefined, 'and shows no carry banner');
    r = runCarry({ ready: true, deal_id: 'deal-B', address: '40 Elm Bend', price: 150000 });
    eq(vm.runInContext('DEAL_ID', r.ctx), 'deal-B', 'a ready analysis carries its deal id');
    eq(r.doc.getElementById('purchase').value, 150000, 'and its numbers');
    r = runCarry({ deal_id: 'deal-C', address: '7 Birch Row', price: 90000 });
    eq(vm.runInContext('DEAL_ID', r.ctx), 'deal-C', 'a record from before the ready mark still carries');
  }

  // ── 4. Lender Packet ────────────────────────────────────────────────
  section('4. Lender Packet');
  {
    const src = inlineScript('layers/lender-packet/artifact/index.html', 'function recompute');
    const doc = fakeDoc();
    const ctx = makeWin(doc, new FakeStorage());
    vm.runInContext(src, ctx, { filename: 'lender-packet.js' });
    const t = id => doc.getElementById(id).textContent;
    const set = (id, v) => { doc.getElementById(id).value = v; };
    eq([t('o-allin'), t('o-arv'), t('o-rent'), t('o-cap'), t('o-l70'), t('o-l80')].join(' '), '— — — — — —', 'empty boxes: every figure is a dash, never a zero');
    eq(doc.getElementById('o-ask').childNodes[0].nodeValue, 'THE ASK: — ', 'no ask yet');
    eq(t('lp-h'), 'No property entered yet', 'no property named');
    set('i-purchase', '100000'); set('i-arv', '150000'); set('i-rent', '1500'); set('lp-addr', '12 Rivergate Way');
    ctx.recompute();
    eq(t('lp-h'), '12 Rivergate Way', 'the typed property is the heading');
    eq(t('o-allin'), '$100K', 'all-in is the price when rehab is blank');
    eq(t('o-cap'), '—', 'no cap rate without the operating costs (no assumed margin)');
    eq(t('o-l80'), '$120,000', '80% of the after-reno value');
    eq(doc.getElementById('o-ask').childNodes[0].nodeValue, 'THE ASK: $100,000 ', 'the ask is all-in with no markover typed');
    set('i-opex', '0');
    ctx.recompute();
    eq(t('o-cap'), '12.0%', 'a typed 0 for operating costs is a real zero');
    set('i-opex', '500'); set('i-rehab', '20000'); set('i-mark', '5000');
    ctx.recompute();
    eq(t('o-cap'), '8.0%', 'cap rate from rent minus operating costs');
    eq(t('o-allin'), '$120K', 'rehab adds to all-in');
    eq(doc.getElementById('o-ask').childNodes[0].nodeValue, 'THE ASK: $125,000 ', 'markover adds to the ask');
    ok(/exceeds 80% LTV by \$5K/.test(t('o-askmeta')), 'and the meta line says it exceeds 80% LTV: ' + t('o-askmeta'));
    set('i-arv', '');
    ctx.recompute();
    eq(doc.getElementById('o-ask').childNodes[0].nodeValue, 'THE ASK: — ', 'clearing the after-reno value clears the ask');
  }

  // ── 5. Tile settings ────────────────────────────────────────────────
  section('5. Tile settings — the earlier default owner copy');
  const TS_SRC = read('shared/fl-tile-settings.js');
  const SETCFG = JSON.parse(read('data/STUB_TILE_SETTINGS.json'));
  const LEGACY = vm.runInNewContext(/LEGACY_DEFAULT_OWNERS = (\[[^\]]*\])/.exec(TS_SRC)[1]);
  const BASE = SETCFG.default_owner;
  const K = o => 'tcc_tile_settings::financials::' + o;
  function fakeServer(initial) {
    const srv = { state: initial === undefined ? null : JSON.parse(JSON.stringify(initial)), puts: [] };
    srv.api = {
      get: () => Promise.resolve(srv.state ? { ok: true, data: { state: JSON.parse(JSON.stringify(srv.state)) } } : { ok: false, status: 404 }),
      put: (k, v) => { srv.puts.push(JSON.parse(JSON.stringify(v))); srv.state = JSON.parse(JSON.stringify(v)); return Promise.resolve({ ok: true }); }
    };
    return srv;
  }
  async function mount(storage, srv) {
    const doc = fakeDoc(), host = fakeEl('host');
    const extra = { fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(JSON.parse(JSON.stringify(SETCFG))) }) };
    if (srv) { extra.flApi = { authed: () => true }; extra.flTileState = srv.api; }
    const ctx = makeWin(doc, storage, extra);
    vm.runInContext(TS_SRC, ctx, { filename: 'fl-tile-settings.js' });
    const ctrl = ctx.FLSettings.mount({ tileId: 'financials', host: host, greet: false });
    await settle();
    return { ctrl, doc, host };
  }
  function click(card, action) { const b = card.querySelectorAll('[data-fls]').find(e => e.getAttribute('data-fls') === action); b.fire('click'); }
  {
    const st = new FakeStorage();
    st.setItem(K(LEGACY[0]), JSON.stringify({ by: 'manual', values: { ltv_max: 55 } }));
    const srv = fakeServer({ owners: { [LEGACY[0]]: { by: 'manual', values: { ltv_max: 55 } } } });
    const a = await mount(st, srv);
    eq(a.ctrl.get().ltv_max, 55, 'before saving: the earlier default owner\'s value is read');
    a.ctrl.openSetup('manual');
    const card = a.doc.getElementById('fls-card');
    a.doc.getElementById('fls_set_ltv_max').value = '60';
    click(card, 'save');
    await settle();
    eq(st.getItem(K(LEGACY[0])), null, 'save removes the earlier default owner key from storage');
    eq(JSON.parse(st.getItem(K(BASE))).values.ltv_max, 60, 'and writes the value under the generic owner');
    const last = srv.puts[srv.puts.length - 1];
    ok(last && !Object.prototype.hasOwnProperty.call(last.owners, LEGACY[0]), 'the server payload no longer holds the earlier owner');
    eq(last && last.owners[BASE] && last.owners[BASE].values.ltv_max, 60, 'and holds the generic owner with the new value');
    // reload on the same device
    const b = await mount(st, srv);
    eq(b.ctrl.get().ltv_max, 60, 'a reload reads the saved value');
    eq(st.getItem(K(LEGACY[0])), null, 'and the old key does not come back');
    // a second device that still holds the stale earlier-owner copy (S-2)
    const st2 = new FakeStorage();
    st2.setItem(K(LEGACY[0]), JSON.stringify({ by: 'manual', values: { ltv_max: 55 } }));
    const c = await mount(st2, srv);
    eq(st2.getItem(K(LEGACY[0])), null, 'another device drops its stale earlier-owner copy once the server no longer has it');
    eq(c.ctrl.get().ltv_max, 60, 'and reads the server value');
    const firstKey = Array.from(st2.m.keys()).filter(k => k.indexOf('tcc_tile_settings::financials::') === 0);
    eq(firstKey.join(','), K(BASE), 'the only financials key left is the generic owner\'s (what Watchlist and the brief router scan)');
  }
  {
    // use the defaults: drops both copies everywhere
    const st = new FakeStorage();
    st.setItem(K(LEGACY[0]), JSON.stringify({ by: 'manual', values: { ltv_max: 55 } }));
    const srv = fakeServer({ owners: { [LEGACY[0]]: { by: 'manual', values: { ltv_max: 55 } } } });
    const a = await mount(st, srv);
    a.ctrl.openSetup('manual');
    click(a.doc.getElementById('fls-card'), 'defaults');
    await settle();
    eq(st.getItem(K(LEGACY[0])), null, 'reset removes the earlier owner key from storage');
    eq(Object.keys(srv.state.owners).length, 0, 'and from the server copy');
    eq(a.ctrl.get().ltv_max, 65, 'and the tile default applies');
  }
  {
    // the server still holds the earlier owner (no device has migrated yet): the local copy stays
    const st = new FakeStorage();
    const srv = fakeServer({ owners: { [LEGACY[0]]: { by: 'manual', values: { ltv_max: 57 } } } });
    const a = await mount(st, srv);
    eq(a.ctrl.get().ltv_max, 57, 'an earlier-owner copy the server still holds is kept and read');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(function (e) { console.log('  CRASH: ' + (e && e.stack || e)); process.exit(1); });
