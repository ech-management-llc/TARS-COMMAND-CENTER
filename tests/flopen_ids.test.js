#!/usr/bin/env node
/* tests/flopen_ids.test.js — TD-138: every tile id the code asks the board to open must exist in config/layers.json.

   A tile is opened by id: a drill-in calls flOpen('<id>') (which posts tcc:open-layer to the board), the board's
   brief items carry open:'<id>', and buttons carry data-open="<id>". A typo or a renamed layer turns any of these
   into a button that silently does nothing. This test reads every shell script, shared script and tile page,
   collects each LITERAL id in those shapes, and fails on any id that config/layers.json does not define.

   Calls whose id is computed at run time (flOpen(id), flOpen(b.getAttribute(...))) cannot be checked here; they are
   counted and listed so a reader can see what is not covered, and the count has a ceiling so a wave of new
   unverifiable calls is noticed.

   Plain node, no dependencies:   node tests/flopen_ids.test.js      (exit 1 on any failure) */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }

/* ── the files that can open a tile ── */
function sourceFiles() {
  const out = ['app.js', 'agents.js', 'index.html'].map((f) => path.join(ROOT, f));
  for (const f of fs.readdirSync(path.join(ROOT, 'shared'))) if (f.endsWith('.js')) out.push(path.join(ROOT, 'shared', f));
  for (const d of fs.readdirSync(path.join(ROOT, 'layers'))) {
    const page = path.join(ROOT, 'layers', d, 'artifact', 'index.html');
    if (fs.existsSync(page)) out.push(page);
  }
  for (const d of ['onboarding', 'reset-password']) {
    const page = path.join(ROOT, d, 'index.html');
    if (fs.existsSync(page)) out.push(page);
  }
  return out.filter((f) => fs.existsSync(f));
}

/* ── the shapes. A quote may be escaped (\') when the call is written inside a JS string of markup. ── */
const Q = String.raw`\\?['"]`;
const ID = '([A-Za-z0-9_-]+)';
const LITERAL = [
  { name: "flOpen('id')", re: new RegExp(String.raw`\bflOpen\(\s*` + Q + ID + Q + String.raw`\s*\)`, 'g') },
  { name: "openLayer('id')", re: new RegExp(String.raw`\bopenLayer\(\s*` + Q + ID + Q + String.raw`\s*\)`, 'g') },
  { name: 'data-open="id"', re: new RegExp(String.raw`\bdata-(?:mg|q|fl)?open=` + Q + ID + Q, 'g') },
  { name: "tcc:open-layer layer:'id'", re: new RegExp(String.raw`tcc:open-layer['"]\s*,\s*layer\s*:\s*` + Q + ID + Q, 'g') },
];
// open:'id' — a brief item's tile, only in the brief router (elsewhere `open:` means other things)
const ROUTER_OPEN = { name: "open:'id' (brief router)", re: new RegExp(String.raw`\bopen\s*:\s*` + Q + ID + Q, 'g') };
const DYNAMIC = /\bflOpen\(\s*(?!\\?['"][A-Za-z0-9_-]+\\?['"]\s*\))(?!id\s*\)\s*\{)/g;   // a call whose argument is not a plain literal (the definition `function flOpen(id){` excluded)

function lineOf(text, index) { return text.slice(0, index).split('\n').length; }

function scan(file, text) {
  const found = [];
  const shapes = LITERAL.concat(path.basename(file) === 'fl-brief-router.js' ? [ROUTER_OPEN] : []);
  // flOpen(el.getAttribute('data-NAME')) in this file: then data-NAME="<literal>" here is a tile id too
  const viaAttr = /\bflOpen\(\s*\w+\.getAttribute\(\s*['"](data-[\w-]+)['"]\s*\)/g;
  let a;
  while ((a = viaAttr.exec(text))) {
    if (/^data-(?:mg|q|fl)?open$/.test(a[1])) continue;            // already a fixed shape
    shapes.push({ name: a[1] + '="id" (read by flOpen)', re: new RegExp(String.raw`\b` + a[1] + '=' + Q + ID + Q, 'g') });
  }
  for (const s of shapes) {
    s.re.lastIndex = 0;
    let m;
    while ((m = s.re.exec(text))) found.push({ id: m[1], shape: s.name, file, line: lineOf(text, m.index) });
  }
  const dynamic = [];
  DYNAMIC.lastIndex = 0;
  let d;
  while ((d = DYNAMIC.exec(text))) {
    const before = text.slice(Math.max(0, d.index - 9), d.index);
    if (/function\s+$/.test(before)) continue;                       // the helper's own definition
    dynamic.push({ file, line: lineOf(text, d.index), text: text.slice(d.index, d.index + 48).split('\n')[0] });
  }
  return { found, dynamic };
}

function layerIds() {
  const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'layers.json'), 'utf8'));
  return new Set((reg.layers || []).map((l) => l.id));
}

/* ── 1. the scanner itself catches a bad id (it must be able to fail) ── */
console.log('scanner self-test');
{
  const sample = [
    "<button onclick=\"flOpen('rent-roll')\">", "h += '<a onclick=\"flOpen(\\'no-such-tile\\')\">';",
    'x.innerHTML = \'<button data-open="inbox">\';', "{ type:'tcc:open-layer', layer:'ghost-tile' }",
    'flOpen(id)', 'function flOpen(id){ }',
    '<button data-step="taxes">', "b.onclick = () => flOpen(b.getAttribute('data-step'));",
  ].join('\n');
  const r = scan('sample.html', sample);
  const ids = r.found.map((f) => f.id).sort();
  ok(JSON.stringify(ids) === JSON.stringify(['ghost-tile', 'inbox', 'no-such-tile', 'rent-roll', 'taxes']),
    'the scanner reads every literal shape, escaped quotes and attribute-fed calls included (got ' + JSON.stringify(ids) + ')');
  ok(r.dynamic.length === 2, 'flOpen(id) and flOpen(b.getAttribute(..)) count as unverifiable calls and the definition does not (got ' + r.dynamic.length + ')');
  const known = new Set(['rent-roll', 'inbox', 'taxes']);
  const missing = r.found.filter((f) => !known.has(f.id)).map((f) => f.id).sort();
  ok(JSON.stringify(missing) === JSON.stringify(['ghost-tile', 'no-such-tile']), 'a missing id is reported (got ' + JSON.stringify(missing) + ')');
  ok(scan('other.html', '<button data-step="ghost">').found.length === 0,
    'data-step is read only in a file whose flOpen reads data-step');
}

/* ── 2. every literal id in the real tree is a real layer ── */
console.log('every literal tile id resolves');
const ids = layerIds();
ok(ids.size >= 40, 'config/layers.json lists the layers (' + ids.size + ')');
const files = sourceFiles();
ok(files.length >= 40, 'scanned the shell, the shared scripts and the tile pages (' + files.length + ' files)');
let all = [], dyn = [];
for (const f of files) {
  const r = scan(f, fs.readFileSync(f, 'utf8'));
  all = all.concat(r.found);
  dyn = dyn.concat(r.dynamic);
}
ok(all.length >= 50, 'found the literal opens (' + all.length + ') — too few means the scan has stopped seeing them');
ok(all.some((f) => f.shape === "open:'id' (brief router)"), 'the brief router\'s open: ids are read');
ok(all.some((f) => f.shape === 'data-open="id"'), 'data-open ids are read');
for (const f of all) {
  ok(ids.has(f.id), path.relative(ROOT, f.file).replace(/\\/g, '/') + ':' + f.line + ' ' + f.shape + ' names "' + f.id +
    '", which is not a layer id in config/layers.json — that button opens nothing');
}

/* ── 3. what cannot be checked is listed, and bounded ── */
console.log('calls with a computed id (not checkable here): ' + dyn.length);
dyn.forEach((d) => console.log('    ' + path.relative(ROOT, d.file).replace(/\\/g, '/') + ':' + d.line + '  ' + d.text.trim()));
ok(dyn.length <= 30, 'computed-id flOpen calls stay few (' + dyn.length + ' of at most 30) — new ones should open by a literal id');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
