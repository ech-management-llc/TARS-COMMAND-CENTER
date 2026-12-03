#!/usr/bin/env node
/* scripts/check_registry.js — the board's layer registry points only at pages that exist (W1-08).

   config/layers.json is the whole home screen: every tile, its group, and the drill-in page a tap
   opens (`drilldown`). A typo in a drilldown path, a deleted layers/<id>/ folder, or a layer whose
   group is not in `groups` ships silently today: the home renders, and the tap opens a 404. This
   check reads the registry and the files on disk and fails on any of:

     - config/layers.json missing or not valid JSON, or with no groups / no layers
     - a layer with no id, or two layers with the same id
     - a layer whose `group` is not one of the declared group ids
     - a non-null `drilldown` that is not a relative path inside layers/ (no scheme, no '..')
     - a `drilldown` whose file (query string and hash removed) does not exist in the checkout

   A null drilldown is a glance-only tile and is fine. Plain node, no dependencies.

       node scripts/check_registry.js [ROOT]     exit 0 ok · 1 problems found */
'use strict';

const fs = require('fs');
const path = require('path');

function checkRegistry(root) {
  const problems = [];
  const file = path.join(root, 'config', 'layers.json');
  let reg;
  try {
    reg = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return { problems: ['config/layers.json could not be read as JSON: ' + e.message], checked: 0 };
  }
  const groups = Array.isArray(reg.groups) ? reg.groups : [];
  const layers = Array.isArray(reg.layers) ? reg.layers : [];
  if (!groups.length) problems.push('config/layers.json declares no groups');
  if (!layers.length) problems.push('config/layers.json declares no layers');
  const groupIds = new Set(groups.map((g) => g && g.id).filter(Boolean));
  const seen = new Set();
  let checked = 0;
  layers.forEach((l, i) => {
    const id = l && typeof l.id === 'string' ? l.id : '';
    const where = id ? 'layer "' + id + '"' : 'layer #' + i;
    if (!id) { problems.push(where + ' has no id'); return; }
    if (seen.has(id)) problems.push(where + ' appears more than once');
    seen.add(id);
    if (!groupIds.has(l.group)) problems.push(where + ' is in group "' + l.group + '", which is not declared in groups');
    const d = l.drilldown;
    if (d === null || d === undefined) return;
    if (typeof d !== 'string' || !d) { problems.push(where + ' has a drilldown that is not a path'); return; }
    const bare = d.split('#')[0].split('?')[0];
    const rel = bare.replace(/^\.\//, '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(d) || d.startsWith('/') || rel.split('/').includes('..') ||
        !rel.startsWith('layers/')) {
      problems.push(where + ' drilldown "' + d + '" is not a relative path inside layers/');
      return;
    }
    checked += 1;
    const target = path.join(root, ...rel.split('/'));
    let isFile = false;
    try { isFile = fs.statSync(target).isFile(); } catch (_) { isFile = false; }
    if (!isFile) problems.push(where + ' drilldown "' + d + '" points at ' + rel + ', which does not exist');
  });
  return { problems, checked };
}

module.exports = { checkRegistry };

if (require.main === module) {
  const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
  const { problems, checked } = checkRegistry(root);
  if (problems.length) {
    problems.forEach((p) => console.log('FAIL: ' + p));
    console.log(problems.length + ' registry problem(s)');
    process.exit(1);
  }
  if (!checked) {
    console.log('FAIL: no drilldown was checked: the registry parse found nothing to verify');
    process.exit(1);
  }
  console.log('OK: config/layers.json is valid; ' + checked + ' drilldown page(s) exist');
}
