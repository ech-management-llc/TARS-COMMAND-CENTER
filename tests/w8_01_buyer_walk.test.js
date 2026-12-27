'use strict';
/* W8-01 — what a first-time buyer trips over. Plain node, nothing reaches a network. Run: node tests/w8_01_buyer_walk.test.js
     1. Company codes are shown without the server's account mark; values and attributes keep the full code.
     2. The Portfolio tile opens the properties. Every tile's settings bar names a real lead.
     3. A table never pushes a page sideways; tick boxes sit by their words; no dark-on-dark text on the two pages that had it. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
let passed = 0, failed = 0;
const ok = (c, m) => { if (c) passed++; else { failed++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m + ' (got ' + JSON.stringify(a) + ')');

// 1. a tiny page: enough of the DOM for the code cleaner
function text(v) { return { nodeType: 3, nodeValue: v, parentNode: null }; }
function el(name, attrs, kids) {
  const e = { nodeType: 1, nodeName: name, attrs: attrs || {}, kids: kids || [], hasAttribute: k => k in e.attrs };
  e.kids.forEach(k => { k.parentNode = e; }); return e;
}
const leaves = n => n.nodeType === 3 ? [n] : [].concat(...n.kids.map(leaves));
let onChange = null;
const CODE = 't1a2b3c4d_RG1';
const cell = text(CODE + ' · Rivergate'), opt = text('Rivergate (' + CODE + ')'), bareOpt = text(CODE), typed = text(CODE), sku = text('part tdeadbeef_ and at1a2b3c4d_RG1');
const optEl = el('OPTION', { value: CODE }, [opt]);
const root = el('HTML', {}, [el('TD', {}, [cell]), optEl, el('OPTION', {}, [bareOpt]), el('TEXTAREA', {}, [typed]), el('P', {}, [sku])]);
const win = { console, URL, Promise, Date, JSON, Math, addEventListener() {}, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  MutationObserver: function (cb) { onChange = cb; this.observe = () => {}; },
  document: { documentElement: root, createTreeWalker: n => { const l = leaves(n); let i = 0; return { nextNode: () => l[i++] || null }; } } };
win.window = win;
vm.runInContext(read('shared/fl-api.js'), vm.createContext(win));
eq(cell.nodeValue, 'RG1 · Rivergate', 'a code already on the page loses the account mark');
eq([opt.nodeValue, optEl.attrs.value], ['Rivergate (RG1)', CODE], 'a picker shows the short code and still sends the full one');
eq([bareOpt.nodeValue, typed.nodeValue], [CODE, CODE], 'words that are themselves the value are left alone');
eq(sku.nodeValue, 'part tdeadbeef_ and at1a2b3c4d_RG1', 'other words are left alone');
const late = text('Save ' + CODE); el('BUTTON', {}, [late]);
onChange([{ type: 'childList', addedNodes: [late] }]); eq(late.nodeValue, 'Save RG1', 'so does one drawn later');
late.nodeValue = 'Remove ' + CODE; onChange([{ type: 'characterData', target: late }]); eq(late.nodeValue, 'Remove RG1', 'and one rewritten in place');

// 2.
const layers = JSON.parse(read('config/layers.json')).layers, byId = id => layers.find(l => l.id === id);
eq(byId('portfolio').drilldown, byId('property-file').drilldown, 'the Portfolio tile goes to the properties');
const lead = vm.runInNewContext('(' + read('shared/fl-tile-settings.js').match(/TILE_LEAD=(\{[^}]*\})/)[1] + ')');
Object.keys(lead).forEach(id => eq(lead[id], byId(id).employee.name, id + ': the settings bar and the Ask button name the same lead'));
ok(!/your employee'/.test(read('shared/fl-tile-settings.js')), 'nobody is called "your employee"');

// 3.
const css = read('artifact.css');
ok(/@media screen\{ \.card:has\(table\)\{overflow-x:auto\} \}/.test(css), 'a wide table scrolls inside its card, and prints whole');
ok(/input\[type=checkbox\],input\[type=radio\]\{width:auto/.test(css), 'tick boxes are not stretched');
ok(!/\.fb-body\{[^}]*#0f172a/.test(read('layers/feedback/artifact/index.html')), 'a report\'s words can be read');
ok(!/pf-legend b \{ color: #0f172a|pf-debtfree \{[^}]*#334155/.test(read('layers/portfolio-facts/artifact/index.html')), 'Portfolio Facts can be read');
console.log(passed + ' passed, ' + failed + ' failed'); process.exit(failed ? 1 : 0);
