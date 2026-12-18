#!/usr/bin/env node
/* tests/w6_09_contrast.test.js — W6-09: text on the board meets WCAG 2.1 AA contrast (4.5:1 for body text).

   Reads the :root colour variables in styles.css and the inline <style> of index.html (plain text parsing, no browser):
     1  --txt, --mut and --dim each reach 4.5:1 on --bg and on --surf (the WCAG relative-luminance formula)
     2  a locked lasso (.grp-locked, clickable: it opens "Set up …") is not dimmed with opacity below 1, so its text keeps
        its contrast; it is greyed and outlined instead. The disabled locked tile (.art.locked-tile, aria-disabled) is
        exempt from the contrast rule and is .6
     3  the utilities exist: .sr-only, .skip-link (off-screen until :focus), a :focus-visible outline, and a
        prefers-reduced-motion block that stops the chevron turns

   Plain node:   node tests/w6_09_contrast.test.js      (exit 1 on any failure) */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function section(t) { console.log(t); }

const CSS = read('styles.css');
const HTML = read('index.html');
const styleStart = HTML.indexOf('<style>'), styleEnd = HTML.indexOf('</style>');
const INLINE = styleStart >= 0 && styleEnd > styleStart ? HTML.slice(styleStart + 7, styleEnd) : '';

// the declarations of the first rule whose selector list is exactly `sel` (comments removed)
function stripComments(css) {
  let out = '', i = 0;
  while (i < css.length) {
    const a = css.indexOf('/*', i);
    if (a < 0) { out += css.slice(i); break; }
    out += css.slice(i, a);
    const b = css.indexOf('*/', a + 2);
    i = b < 0 ? css.length : b + 2;
  }
  return out;
}
function rules(css) {
  const out = [];
  const s = stripComments(css);
  let i = 0, depth = 0, start = 0;
  const stack = [];
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === '{') { stack.push(s.slice(start, i).trim()); start = i + 1; depth++; }
    else if (c === '}') {
      const sel = stack.pop();
      const body = s.slice(start, i);
      if (body.indexOf('{') < 0) out.push({ sel, body: body.trim(), within: stack.slice() });
      start = i + 1; depth--;
    }
  }
  return out;
}
function decls(body) {
  const m = {};
  body.split(';').forEach((d) => { const k = d.indexOf(':'); if (k > 0) m[d.slice(0, k).trim()] = d.slice(k + 1).trim(); });
  return m;
}
function rule(list, sel) { return list.find((r) => r.sel.replace(/\s+/g, ' ') === sel); }

function hex(c) {
  let h = String(c).trim().replace(/^#/, '');
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  return [0, 2, 4].map((k) => parseInt(h.slice(k, k + 2), 16));
}
function lum(rgb) {
  const ch = rgb.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
function ratio(a, b) { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }

section('1. text colours on the board backgrounds');
const CSS_RULES = rules(CSS);
const root = decls((rule(CSS_RULES, ':root') || { body: '' }).body);
const V = {};
['--bg', '--surf', '--txt', '--mut', '--dim'].forEach((k) => { V[k] = hex(root[k]); ok(!!V[k], k + ' is a hex colour in :root: ' + root[k]); });
// the formula itself, on known pairs
ok(Math.abs(ratio([0, 0, 0], [255, 255, 255]) - 21) < 1e-9, 'black on white is 21:1');
ok(Math.abs(ratio(hex('#6b6b73'), hex('#0a0a0b')) - 3.75) < 0.01, 'the old --dim was 3.75:1 on --bg (the failure this fixes)');
for (const fg of ['--txt', '--mut', '--dim']) {
  for (const bg of ['--bg', '--surf']) {
    const r = V[fg] && V[bg] ? ratio(V[fg], V[bg]) : 0;
    ok(r >= 4.5, fg + ' on ' + bg + ' is ' + r.toFixed(2) + ':1 (needs 4.5)');
  }
}
ok(Math.abs(ratio(V['--dim'], V['--bg']) - 5.78) < 0.01, '--dim on --bg is 5.78:1');

section('2. locked areas');
const IN_RULES = rules(INLINE);
const locked = rule(IN_RULES, '.grp-locked');
ok(!!locked, 'index.html styles .grp-locked');
const ld = decls(locked ? locked.body : '');
ok(!('opacity' in ld) || parseFloat(ld.opacity) >= 1, '.grp-locked carries no opacity below 1: ' + (ld.opacity || 'none'));
ok(/grayscale/.test(ld.filter || ''), 'it is still greyed (grayscale)');
ok(/dashed/.test(ld.border || ld['border-style'] || '') && /var\(--line/.test(ld.border || ''), 'and outlined with a dashed var(--line) border');
const anyLockedOpacity = IN_RULES.concat(CSS_RULES).filter((r) => /(^|[\s,])\.grp-locked(?![\w-])/.test(r.sel) && /\bopacity\s*:/.test(r.body));
ok(anyLockedOpacity.every((r) => parseFloat(decls(r.body).opacity) >= 1), 'no other .grp-locked rule dims it with opacity');
const lt = decls((rule(IN_RULES, '.art.locked-tile') || { body: '' }).body);
ok(parseFloat(lt.opacity) === 0.6, 'the disabled locked tile is .6 (was .45): ' + lt.opacity);
ok(HTML.indexOf('.grp-toggle-locked') > 0 && /color:var\(--mut/.test((rule(IN_RULES, '.grp-toggle-locked') || { body: '' }).body), 'a locked lasso\'s words stay in var(--mut) (7:1 on --bg)');
ok(ratio(hex(root['--mut']), V['--bg']) >= 7, '--mut on --bg is at least 7:1');

section('3. utilities');
const sr = decls((rule(CSS_RULES, '.sr-only') || { body: '' }).body);
ok(sr.position && /absolute/.test(sr.position) && sr.width === '1px' && sr.height === '1px' && /clip|clip-path/.test(Object.keys(sr).join(' ')), '.sr-only hides visually, not from screen readers');
const sk = decls((rule(CSS_RULES, '.skip-link') || { body: '' }).body);
const skf = decls((rule(CSS_RULES, '.skip-link:focus') || { body: '' }).body);
ok(/-9999px/.test(sk.left || '') && skf.left && !/-/.test(skf.left), '.skip-link is off-screen until :focus');
const fv = CSS_RULES.find((r) => /:focus-visible/.test(r.sel) && /\bbutton:focus-visible\b/.test(r.sel) && /\[tabindex\]:focus-visible/.test(r.sel));
ok(!!fv && /outline\s*:\s*2px solid #c4b5fd/.test(fv.body) && /outline-offset\s*:\s*2px/.test(fv.body), 'a global :focus-visible outline (2px solid #c4b5fd, offset 2px) for buttons, links, fields and [tabindex]');
['a:focus-visible', 'input:focus-visible', 'select:focus-visible', 'textarea:focus-visible'].forEach((s) => ok(!!fv && fv.sel.indexOf(s) >= 0, 'it covers ' + s));
const rm = CSS_RULES.filter((r) => r.within.some((w) => /prefers-reduced-motion:\s*reduce/.test(w)));
ok(rm.some((r) => /\.grp-chev/.test(r.sel) && /\.bi-chev/.test(r.sel) && /transition\s*:\s*none/.test(r.body)), 'reduced motion: the chevrons do not turn');
ok(/prefers-reduced-motion: reduce\)\{ \.setup-cta, \.setup-cta-go \{ animation:none; \}/.test(INLINE), 'reduced motion: the setup pulse stays off (index.html)');

console.log((failed ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
