'use strict';
/* tests/w6_08_sweep_rules.js — the layer sweep's static rules (W6-08). Plain node, no dependencies.

   Every board drill-in under layers/<id>/artifact/ must pass every rule here, the template included, so a
   tile is safe and honest whichever copy of the board serves it. tests/w6_08a_layer_sweep.test.js and
   tests/w6_08b_layer_sweep.test.js run the rules over their own lasso sets; run on its own this file
   checks itself on made-up good and bad snippets (the way tests/mini_dom.js does), so tests/run.js
   passing it proves every rule can fail.

   Exports
     LASSO_A, LASSO_B      which job owns which layer directory (together: every layer, no overlap)
     filesOf(dir)          every *.html and *.js under layers/<dir>/artifact/ -> [{ file, text }]
     visibleText(html)     the words a person sees: script, style and comments dropped, tags stripped,
                           a few entities decoded, ’ read as '. Line breaks are kept so hits have lines.
     scanInventory()       LASSO_A ∪ LASSO_B equals every layer with an artifact/index.html, no overlap
     scanEnvInclude, scanHosts, scanEscapers, scanInlineHandlers, scanMessaging, scanCopy, scanFrozen,
     scanControls, scanStorage      each (file, text) -> [{ file, line, rule, snippet }]
     RULES                 every per-file rule above, by name
     scanDirs(dirs)        every rule over every file of those layers -> hits

   The rules
     env-include   an HTML page loads ../../../config/env.js, with no ?v=, as its FIRST script (before any
                   shared/ include), and no layer file sets FL_API_BASE / FL_AGENT_BASE / FL_SUPABASE itself
     hosts         no production host (foundationlayerhq.com, fly.dev, supabase.co, echmanagement.services)
                   is written into a layer file; the one allowed line is System Requirements' named default
     escaper       every regex class used as an HTML escaper holds all five characters & < > " '
     inline-handler  no JavaScript string concatenates a value into an on<event>= attribute
     messaging     postMessage targets location.origin (or the exact ownOrigin() helper; never '*'); a message
                   listener's first statement is
                   if (!e || e.origin !== location.origin || e.source !== window.parent) return;
                   and a view-config target is checked against /^[\w-]+$/ before it goes into a selector
     copy          no developer words on screen (TD-123, KEEP-GATED, stub, L0/L1/L2, tenant_id, JWT, endpoint,
                   FL_..., W6-08), in the visible text or in strings written to the screen
     frozen        the no-access wording is exactly "You don't have access to any companies yet." and
                   "Ask the owner of this account to give you access."
     controls      every <input>, <select> and <textarea> in static markup has a label (a <label for>, a
                   wrapping <label>, aria-label or aria-labelledby); a placeholder alone is not a label
     storage       a raw localStorage.getItem/setItem in a layer sits in the no-FLState fallback branch and
                   says so with a TD-264 marker comment on its line (tiles read through FLState: TD-264)

   No regex here matches script tags or strips markup (CodeQL): the HTML is walked by hand and with
   tests/_html_scan.js. Made-up snippets only. */
const fs = require('fs');
const path = require('path');
const H = require('./_html_scan');

const ROOT = path.join(__dirname, '..');
const LAYERS = path.join(ROOT, 'layers');

const LASSO_A = [
  // overview
  'system', 'capital-rules', 'watchlist', 'learn-coach', 'goals-growth',
  // market
  'market-info', 'market-catalog', 'deal-finder', 'deal-analyzer', 'deal-screener',
  // portfolio
  'property-file', 'lender-packet', 'rent-roll',
  // brief
  'calendar', 'punch-list', 'recurring',
  // financial
  'financials', 'portfolio-facts', 'vendors-payables', 'taxes', 'insurance', 'reserves-capex',
  'investor-reporting', 'sell-exit',
];
const LASSO_B = [
  // build
  'build-renovate', 'maintenance', 'compliance',
  // legal
  'legal', 'sign', 'entities', 'tenant-screening',
  // it
  'website-it', 'connections',
  // admin
  'team-access', 'inbox', 'document-navigator', 'construction-files', 'sensitive-documents',
  'system-requirements', 'personal-information', 'accounts-banking', 'loans-lenders',
  'vendors-professionals', 'employees', 'business-plan', 'plans-billing', 'tenant-portal', 'resources',
  'feedback',
  // W5-14, and the template every new layer starts from
  'payroll', '_TEMPLATE',
];

const ENV_SRC = '../../../config/env.js';
const PROD_DOMAINS = ['foundationlayerhq.com', 'fly.dev', 'supabase.co', 'echmanagement.services'];
// The one line allowed to name a production host: System Requirements' default board address, used only
// when config/env.js did not say which board this is.
const HOST_ALLOW = [
  { file: 'layers/system-requirements/artifact/index.html', line: "var DEFAULT_BOARD_HOST = 'tcc.echmanagement.services';" },
];
// The five wave 2b pages whose listener tests/w2b_fix_round.test.js lifts out and runs in a context with no
// `window`: there the origin check alone is accepted until that test's context carries a window (W6-INT).
const ORIGIN_ONLY_OK = ['taxes', 'deal-finder', 'watchlist', 'system', 'capital-rules']
  .map((d) => 'layers/' + d + '/artifact/index.html');
const FROZEN_1 = "You don't have access to any companies yet.";
const FROZEN_2 = 'Ask the owner of this account to give you access.';
const SKIP_TYPES = ['hidden', 'button', 'submit', 'reset', 'image'];

// ── small helpers ──────────────────────────────────────────────────
function rel(abs) { return path.relative(ROOT, abs).split(path.sep).join('/'); }
function lineAt(text, idx) { let n = 1; for (let i = 0; i < idx && i < text.length; i++) if (text[i] === '\n') n++; return n; }
function lineText(text, line) { return (text.split('\n')[line - 1] || '').trim().slice(0, 160); }
function hit(file, text, idx, rule, snippet) {
  const line = lineAt(text, idx);
  return { file, line, rule, snippet: snippet === undefined ? lineText(text, line) : String(snippet).slice(0, 160) };
}
function isSpace(c) { return c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f'; }
function isLetter(c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'); }
function isHtml(file) { return file.toLowerCase().endsWith('.html'); }
function newlinesOf(s) { let o = ''; for (let i = 0; i < s.length; i++) if (s[i] === '\n') o += '\n'; return o; }
function apos(s) { return String(s).split('\u2019').join("'").split("\\'").join("'"); }

function filesOf(dir) {
  const base = path.join(LAYERS, dir, 'artifact');
  const out = [];
  (function walk(d) {
    if (!fs.existsSync(d)) return;
    for (const name of fs.readdirSync(d).sort()) {
      const abs = path.join(d, name);
      if (fs.statSync(abs).isDirectory()) walk(abs);
      else if (/\.(html|js)$/i.test(name)) out.push({ file: rel(abs), text: fs.readFileSync(abs, 'utf8') });
    }
  })(base);
  return out;
}

// Replace the [start, end) regions with only the line breaks they held, so later line numbers stay true.
function blankRegions(text, regions) {
  regions = regions.slice().sort((a, b) => a.start - b.start);
  let out = '', pos = 0;
  for (const r of regions) {
    if (r.start < pos) continue;
    out += text.slice(pos, r.start) + newlinesOf(text.slice(r.start, r.end));
    pos = r.end;
  }
  return out + text.slice(pos);
}
function rawBlocks(text, name) {
  const lower = text.toLowerCase();
  const out = [];
  let i = lower.indexOf('<' + name);
  while (i >= 0) {
    const c = lower[i + 1 + name.length];
    if (c === undefined || isSpace(c) || c === '>' || c === '/') {
      const close = lower.indexOf('</' + name, i + 1);
      const gt = close < 0 ? -1 : lower.indexOf('>', close);
      const end = gt < 0 ? text.length : gt + 1;
      out.push({ start: i, end });
      i = lower.indexOf('<' + name, end);
    } else {
      i = lower.indexOf('<' + name, i + 1);
    }
  }
  return out;
}
function commentRegions(text) {
  const out = [];
  let i = text.indexOf('<!--');
  while (i >= 0) {
    const e = text.indexOf('-->', i + 4);
    const end = e < 0 ? text.length : e + 3;
    out.push({ start: i, end });
    i = text.indexOf('<!--', end);
  }
  return out;
}
// The markup only: scripts, styles and comments blanked (line breaks kept).
function markupOnly(html) {
  html = String(html);
  const regions = H.scriptBlocks(html).map((b) => ({ start: b.start, end: b.end }))
    .concat(rawBlocks(html, 'style'), commentRegions(html));
  return blankRegions(html, regions);
}
// Tags dropped by hand, line breaks kept.
function dropTags(s) {
  let out = '';
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i];
    const nx = s[i + 1] || '';
    if (c === '<' && (isLetter(nx) || nx === '/' || nx === '!')) {
      const gt = s.indexOf('>', i);
      const end = gt < 0 ? n : gt + 1;
      out += newlinesOf(s.slice(i, end)) + ' ';
      i = end;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}
function decode(s) {
  const pairs = [['&nbsp;', ' '], ['&rsquo;', "'"], ['&#39;', "'"], ['&#x27;', "'"], ['&quot;', '"'],
    ['&lt;', '<'], ['&gt;', '>'], ['&middot;', '·'], ['&mdash;', '—'], ['&amp;', '&']];   // &amp; last
  for (const [a, b] of pairs) s = s.split(a).join(b);
  return s;
}
function visibleText(html) { return apos(decode(dropTags(markupOnly(html)))); }

// Start tags with their positions: [{ name, attrs: {name: value}, start, end, closing }]
function readAttrs(html, i) {
  const attrs = {};
  const n = html.length;
  while (i < n) {
    const c = html[i];
    if (c === '>') return { attrs, end: i + 1 };
    if (isSpace(c) || c === '/') { i++; continue; }
    let j = i;
    while (j < n && !isSpace(html[j]) && html[j] !== '>' && html[j] !== '=') j++;
    if (j === i) j = i + 1;
    const name = html.slice(i, j).toLowerCase();
    let k = j;
    while (k < n && isSpace(html[k])) k++;
    let value = '';
    if (html[k] === '=') {
      k++;
      while (k < n && isSpace(html[k])) k++;
      const q = html[k];
      if (q === '"' || q === "'") {
        const close = html.indexOf(q, k + 1);
        value = html.slice(k + 1, close < 0 ? n : close);
        k = close < 0 ? n : close + 1;
      } else {
        let m = k;
        while (m < n && !isSpace(html[m]) && html[m] !== '>') m++;
        value = html.slice(k, m);
        k = m;
      }
      i = k;
    } else {
      i = j;
    }
    attrs[name] = value;
  }
  return { attrs, end: n };
}
function tagList(markup) {
  const out = [];
  const n = markup.length;
  let i = markup.indexOf('<');
  while (i >= 0 && i < n) {
    const closing = markup[i + 1] === '/';
    const s = closing ? i + 2 : i + 1;
    if (isLetter(markup[s] || '')) {
      let j = s;
      while (j < n && !isSpace(markup[j]) && markup[j] !== '>' && markup[j] !== '/') j++;
      const r = readAttrs(markup, j);
      out.push({ name: markup.slice(s, j).toLowerCase(), attrs: r.attrs, start: i, end: r.end, closing });
      i = markup.indexOf('<', r.end);
    } else {
      i = markup.indexOf('<', i + 1);
    }
  }
  return out;
}

// The JavaScript text of a file: a .js file whole, an HTML file's inline scripts in place (markup blanked).
function scriptText(file, text) {
  if (!isHtml(file)) return text;
  const blocks = H.scriptBlocks(text).filter((b) => b.src === null);
  let out = '', pos = 0;
  for (const b of blocks) {
    const bodyStart = text.indexOf(b.body, b.start);   // the body starts right after the opening tag's '>'
    out += newlinesOf(text.slice(pos, bodyStart)) + b.body;
    pos = bodyStart + b.body.length;
  }
  return out + newlinesOf(text.slice(pos));
}

// JavaScript string literals on one line -> [{ q, value, start, end }] (escapes kept as written).
function literalsOf(line) {
  const out = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    const c = line[i];
    if (c === '/' && line[i + 1] === '/') break;
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < n && line[j] !== c) { if (line[j] === '\\') j++; j++; }
      out.push({ q: c, value: line.slice(i + 1, j), start: i, end: j + 1 });
      i = j + 1;
      continue;
    }
    i++;
  }
  return out;
}

// ── inventory ──────────────────────────────────────────────────────
function scanInventory(layersDir) {
  const dir = layersDir || LAYERS;
  const out = [];
  const real = fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, 'artifact', 'index.html'))).sort();
  const a = new Set(LASSO_A), b = new Set(LASSO_B);
  for (const d of real) {
    if (!a.has(d) && !b.has(d)) out.push({ file: 'layers/' + d, line: 0, rule: 'inventory', snippet: 'a layer no job owns: add it to LASSO_A or LASSO_B' });
  }
  for (const d of LASSO_A) {
    if (b.has(d)) out.push({ file: 'layers/' + d, line: 0, rule: 'inventory', snippet: 'in both LASSO_A and LASSO_B' });
  }
  for (const d of LASSO_A.concat(LASSO_B)) {
    if (real.indexOf(d) < 0) out.push({ file: 'layers/' + d, line: 0, rule: 'inventory', snippet: 'listed, but there is no layers/' + d + '/artifact/index.html' });
  }
  return out;
}

// ── env-include ────────────────────────────────────────────────────
function scanEnvInclude(file, text) {
  const out = [];
  const js = scriptText(file, text);
  const set = /\b(?:window\.)?FL_(?:API_BASE|AGENT_BASE|SUPABASE)\s*=(?!=)/g;
  let m;
  while ((m = set.exec(js))) out.push(hit(file, js, m.index, 'env-include', 'a tile sets ' + m[0].trim() + ' itself (config/env.js does that)'));
  if (!isHtml(file)) return out;
  const blocks = H.scriptBlocks(text);
  const isIndex = file.endsWith('/index.html');
  if (!blocks.length && !isIndex) return out;
  const envAt = blocks.findIndex((b) => b.src !== null && b.src.split('?')[0].trim() === ENV_SRC);
  if (envAt < 0) { out.push(hit(file, text, 0, 'env-include', 'no <script src="' + ENV_SRC + '"> on this page')); return out; }
  const env = blocks[envAt];
  if (env.src.indexOf('?') >= 0) out.push(hit(file, text, env.start, 'env-include', 'config/env.js carries a query string (config/ is network-first: no ?v=)'));
  const firstShared = blocks.findIndex((b) => b.src !== null && b.src.indexOf('shared/') >= 0);
  if (envAt !== 0) out.push(hit(file, text, env.start, 'env-include', 'config/env.js is not the first script on the page'));
  else if (firstShared >= 0 && firstShared < envAt) out.push(hit(file, text, env.start, 'env-include', 'a shared/ include comes before config/env.js'));
  return out;
}

// ── hosts ──────────────────────────────────────────────────────────
function scanHosts(file, text) {
  const out = [];
  const lines = text.split('\n');
  lines.forEach((ln, i) => {
    const bad = H.hostTokens(ln).filter((h) => PROD_DOMAINS.some((d) => H.hostIsOrUnder(h, d)));
    if (!bad.length) return;
    if (HOST_ALLOW.some((a) => a.file === file && ln.trim() === a.line)) return;
    out.push({ file, line: i + 1, rule: 'hosts', snippet: 'production host written into a tile: ' + bad[0] });
  });
  return out;
}

// ── escaper ────────────────────────────────────────────────────────
function scanEscapers(file, text) {
  const out = [];
  let i = text.indexOf('replace(/[');
  while (i >= 0) {
    const s = i + 'replace(/['.length;
    let j = s;
    while (j < text.length && text[j] !== ']' && text[j] !== '\n') { if (text[j] === '\\') j++; j++; }
    const cls = text.slice(s, j);
    if (cls.indexOf('<') >= 0 || cls.indexOf('&') >= 0) {
      const missing = ['&', '<', '>', '"', "'"].filter((c) => cls.indexOf(c) < 0);
      if (missing.length) out.push(hit(file, text, i, 'escaper', 'HTML escaper without ' + missing.join(' ') + ': /[' + cls + ']/'));
    }
    i = text.indexOf('replace(/[', j);
  }
  // a chained escaper, .replace(/&/g,'&amp;').replace(/</g,'&lt;')...: the whole chain must map all five
  let c = text.indexOf('.replace(/</g');
  while (c >= 0) {
    const chain = chainAround(text, c);
    const has = (ch) => CHAIN_RE[ch].test(chain);
    const missing = ['&', '<', '>', '"', "'"].filter((ch) => !has(ch));
    if (missing.length) out.push(hit(file, text, c, 'escaper', 'chained HTML escaper without ' + missing.join(' ')));
    c = text.indexOf('.replace(/</g', c + 1);
  }
  return out;
}
const CHAIN_RE = {
  '&': /\.replace\(\/&\/g/, '<': /\.replace\(\/<\/g/, '>': /\.replace\(\/>\/g/,
  '"': /\.replace\(\/\\?"\/g/, "'": /\.replace\(\/\\?'\/g/,
};
// The statement a .replace( at i belongs to: back over continuation lines that start with '.', forward
// (strings respected) to the ';' or closing bracket that ends it.
function chainAround(text, i) {
  let start = text.lastIndexOf('\n', i) + 1;
  while (start > 0) {
    const prevStart = text.lastIndexOf('\n', start - 2) + 1;
    if (text.slice(start, text.indexOf('\n', start) < 0 ? text.length : text.indexOf('\n', start)).trim()[0] !== '.') break;
    start = prevStart;
  }
  let depth = 0, j = i;
  for (; j < text.length; j++) {
    const ch = text[j];
    if (ch === "'" || ch === '"' || ch === '`') { let k = j + 1; while (k < text.length && text[k] !== ch && text[k] !== '\n') { if (text[k] === '\\') k++; k++; } j = k; continue; }
    if (ch === '/' && text[j - 1] === '(') { let k = j + 1; while (k < text.length && text[k] !== '/' && text[k] !== '\n') { if (text[k] === '\\') k++; k++; } j = k; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') { depth--; if (depth < 0) break; }
    else if (ch === ';' && depth === 0) break;
  }
  return text.slice(start, j);
}

// ── inline-handler ─────────────────────────────────────────────────
function scanInlineHandlers(file, text) {
  const out = [];
  const n = text.length;
  for (let i = 1; i + 2 < n; i++) {
    const p = text[i - 1];
    if (!(isSpace(p) || p === '"' || p === "'" || p === '/')) continue;
    if (text.slice(i, i + 2).toLowerCase() !== 'on') continue;
    let j = i + 2;
    while (j < n && isLetter(text[j])) j++;
    if (j === i + 2) continue;
    let k = j;
    while (k < n && (text[k] === ' ' || text[k] === '\t')) k++;
    if (text[k] !== '=') continue;
    k++;
    while (k < n && (text[k] === ' ' || text[k] === '\t')) k++;
    let escaped = false;
    if (text[k] === '\\') { escaped = true; k++; }
    const q = text[k];
    if (q !== '"' && q !== "'" && q !== '`') {
      // an unquoted handler value, onclick=go('+id+'): it runs to the next space or '>'
      let e = k;
      while (e < n && !isSpace(text[e]) && text[e] !== '>') e++;
      const uv = text.slice(k, e);
      if (/['"`]\s*\+|\+\s*['"`]|\$\{/.test(uv)) out.push(hit(file, text, i, 'inline-handler', 'a value is concatenated into an unquoted ' + text.slice(i, j) + '=: ' + uv.slice(0, 80)));
      continue;
    }
    const eol = text.indexOf('\n', k);
    const stopAt = eol < 0 ? n : eol;
    const end = escaped ? text.indexOf('\\' + q, k + 1) : text.indexOf(q, k + 1);
    const value = text.slice(k + 1, end < 0 || end > stopAt ? stopAt : end);
    let bad = value.indexOf('${') >= 0;
    for (let m = 0; !bad && m < value.length; m++) {
      if (value[m] !== '+') continue;
      let a = m - 1; while (a >= 0 && value[a] === ' ') a--;
      let b = m + 1; while (b < value.length && value[b] === ' ') b++;
      const before = a >= 0 && (value[a] === "'" || value[a] === '"' || value[a] === '`') && value[a - 1] !== '\\';
      const after = b < value.length && (value[b] === "'" || value[b] === '"' || value[b] === '`');
      if (before || after) bad = true;
    }
    if (bad) out.push(hit(file, text, i, 'inline-handler', 'a value is concatenated into ' + text.slice(i, j) + '=: ' + value.slice(0, 80)));
  }
  // setAttribute('onclick', ...) with anything but one plain string
  const sa = /\.setAttribute\(\s*(['"`])on[a-zA-Z]+\1\s*,/g;
  let m;
  while ((m = sa.exec(text))) {
    const r = callArgs(text, text.indexOf('(', m.index));
    const v = (r.args[1] || '').trim();
    const plain = /^(['"])(?:(?!\1)[^\\]|\\.)*\1$/.test(v);
    if (!plain) out.push(hit(file, text, m.index, 'inline-handler', 'setAttribute puts a value into an event handler: ' + v.slice(0, 80)));
  }
  return out;
}

// ── messaging ──────────────────────────────────────────────────────
// The text from an opening '(' at i to its matching ')', strings and brackets respected -> { args, end }
function callArgs(text, i) {
  const args = [];
  let depth = 0, cur = '', j = i;
  for (; j < text.length; j++) {
    const c = text[j];
    if (c === "'" || c === '"' || c === '`') {
      let k = j + 1;
      while (k < text.length && text[k] !== c) { if (text[k] === '\\') k++; k++; }
      cur += text.slice(j, k + 1);
      j = k;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') { depth++; if (depth === 1 && c === '(') continue; }
    if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) { args.push(cur.trim()); break; } }
    if (c === ',' && depth === 1) { args.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  return { args, end: j };
}
// The one helper a post may name instead of location.origin: it returns the page's own origin, or '/'
// (which a browser also reads as "this page's own origin") where the page has none to read.
const OWN_ORIGIN_FN = "functionownOrigin(){varo=window.location&&window.location.origin;return(o&&o!=='null')?o:'/';}";
function squash(s) { let o = ''; for (const c of s) if (!isSpace(c)) o += c; return o; }
function scanMessaging(file, text) {
  const out = [];
  const js = scriptText(file, text);
  // (a) every post goes to the board's own origin
  let i = js.indexOf('.postMessage(');
  while (i >= 0) {
    const r = callArgs(js, i + '.postMessage'.length);
    const target = r.args.length > 1 ? squash(r.args[r.args.length - 1]) : '';
    const own = target === 'ownOrigin()' && squash(js).indexOf(OWN_ORIGIN_FN) >= 0;
    if (!own && !/^(?:(?:window|root|self)\.)?location\.origin$/.test(target)) {
      out.push(hit(file, js, i, 'messaging', 'postMessage target is ' + (target || '(none)') + ', not location.origin'));
    }
    i = js.indexOf('.postMessage(', i + 1);
  }
  // (b) every listener checks origin and source first
  const re = /addEventListener\(\s*(['"])message\1\s*,\s*/g;
  let m;
  while ((m = re.exec(js))) {
    const after = js.slice(m.index + m[0].length);
    const fm = /^(?:function\s*\w*\s*\(\s*(\w+)\s*\)|\(\s*(\w+)\s*\)\s*=>|(\w+)\s*=>)\s*\{/.exec(after);
    if (!fm) { out.push(hit(file, js, m.index, 'messaging', 'a message listener that is not an inline function: its checks cannot be read')); continue; }
    const p = fm[1] || fm[2] || fm[3];
    const body = after.slice(fm[0].length);
    const semi = body.indexOf('return;');
    const first = squash(semi < 0 ? body.slice(0, 200) : body.slice(0, semi + 'return;'.length));
    const full = 'if(!' + p + '||' + p + '.origin!==location.origin||' + p + '.source!==window.parent)return;';
    const originOnly = 'if(!' + p + '||' + p + '.origin!==location.origin)return;';
    if (first === full) continue;
    if (first === originOnly && ORIGIN_ONLY_OK.indexOf(file) >= 0) continue;
    out.push(hit(file, js, m.index, 'messaging', 'a message listener does not start with the origin and source check'));
  }
  const om = /\bonmessage\s*=/.exec(js);
  if (om) out.push(hit(file, js, om.index, 'messaging', 'onmessage= listener (use addEventListener with the origin and source check)'));
  // (c) a view-config target is checked before it is built into a selector, whether the selector is
  // written inside querySelector(...) or built into a variable first (var sel = '[data-view-...="'+op.target+'"]')
  const lines = js.split('\n');
  const intoSelector = /\+\s*(?:String\(\s*)?op\.target\b/;
  lines.forEach((ln, idx) => {
    if (!intoSelector.test(ln) || !/querySelector|\[data-/.test(ln)) return;
    const prior = lines.slice(Math.max(0, idx - 8), idx + 1).join('\n');
    if (prior.indexOf('/^[\\w-]+$/.test(') < 0) out.push({ file, line: idx + 1, rule: 'messaging', snippet: 'a view-config target goes into a selector without the /^[\\w-]+$/ check' });
  });
  return out;
}

// ── copy ───────────────────────────────────────────────────────────
const COPY_BANNED = [
  [/\bTD-\d+/, 'a debt-register number'],
  [/KEEP-GATED/, 'KEEP-GATED'],
  [/\bstubs?\b/i, 'the word stub'],
  [/\bL[012]\b/, 'an approval level code (L0/L1/L2)'],
  [/\btenant_id\b/, 'tenant_id'],
  [/\bJWT\b/, 'JWT'],
  [/\bendpoints?\b/i, 'the word endpoint'],
  [/\bFL_[A-Z_]+/, 'a setting name'],
  [/\bW\d-\d+/, 'a work-item number'],
];
const COPY_LINE = /\.(?:textContent|innerHTML|innerText)\s*\+?=|insertAdjacentHTML\(|\b(?:say|msg|note)\s*\(/;
function bannedIn(s) { for (const [re, what] of COPY_BANNED) if (re.test(s)) return what; return null; }
function scanCopy(file, text) {
  const out = [];
  if (isHtml(file)) {
    visibleText(text).split('\n').forEach((ln, i) => {
      const what = bannedIn(ln);
      if (what) out.push({ file, line: i + 1, rule: 'copy', snippet: what + ' on the screen: ' + ln.trim().slice(0, 100) });
    });
  }
  scriptText(file, text).split('\n').forEach((ln, i) => {
    if (!COPY_LINE.test(ln)) return;
    for (const lit of literalsOf(ln)) {
      const words = apos(decode(dropTags(lit.value)));
      const what = bannedIn(words);
      if (what) { out.push({ file, line: i + 1, rule: 'copy', snippet: what + ' written to the screen: ' + lit.value.slice(0, 100) }); break; }
    }
  });
  return out;
}

// ── frozen ─────────────────────────────────────────────────────────
function scanFrozen(file, text) {
  const out = [];
  text.split('\n').forEach((raw, i) => {
    const ln = apos(raw);
    if (/access to any compan/i.test(ln) && ln.indexOf(FROZEN_1) < 0) {
      out.push({ file, line: i + 1, rule: 'frozen', snippet: 'the no-access sentence is not exactly: ' + FROZEN_1 });
    }
    if (/Ask the owner of this account to give/i.test(ln) && ln.indexOf(FROZEN_2) < 0) {
      out.push({ file, line: i + 1, rule: 'frozen', snippet: 'the ask-the-owner sentence is not exactly: ' + FROZEN_2 });
    }
  });
  return out;
}

// ── controls ───────────────────────────────────────────────────────
function scanControls(file, text) {
  if (!isHtml(file)) return [];
  const out = [];
  const markup = markupOnly(text);
  const list = tagList(markup);
  const labelFor = new Set(list.filter((t) => t.name === 'label' && !t.closing && t.attrs.for).map((t) => t.attrs.for));
  let depth = 0;
  for (const t of list) {
    if (t.name === 'label') { depth = Math.max(0, depth + (t.closing ? -1 : 1)); continue; }
    if (t.closing || (t.name !== 'input' && t.name !== 'select' && t.name !== 'textarea')) continue;
    const type = String(t.attrs.type || '').toLowerCase();
    if (t.name === 'input' && SKIP_TYPES.indexOf(type) >= 0) continue;
    const a = t.attrs;
    const labeled = depth > 0 || (a['aria-label'] && a['aria-label'].trim()) || (a['aria-labelledby'] && a['aria-labelledby'].trim()) || (a.id && labelFor.has(a.id));
    if (!labeled) out.push(hit(file, markup, t.start, 'controls', 'a <' + t.name + (a.id ? ' id="' + a.id + '"' : '') + '> with no label' + (a.placeholder ? ' (a placeholder is not a label)' : '')));
  }
  return out;
}

// ── storage ────────────────────────────────────────────────────────
function scanStorage(file, text) {
  const out = [];
  scriptText(file, text).split('\n').forEach((ln, i) => {
    if (!/\blocalStorage\.(?:getItem|setItem)\s*\(/.test(ln)) return;
    if (ln.indexOf('TD-264') >= 0) return;
    out.push({ file, line: i + 1, rule: 'storage', snippet: 'raw localStorage outside the marked no-FLState fallback (read through FLState: TD-264): ' + ln.trim().slice(0, 90) });
  });
  return out;
}

const RULES = { scanEnvInclude, scanHosts, scanEscapers, scanInlineHandlers, scanMessaging, scanCopy, scanFrozen, scanControls, scanStorage };

function scanDirs(dirs) {
  const out = [];
  for (const d of dirs) {
    const files = filesOf(d);
    if (!files.length) { out.push({ file: 'layers/' + d, line: 0, rule: 'inventory', snippet: 'no files under artifact/' }); continue; }
    for (const f of files) for (const k of Object.keys(RULES)) out.push(...RULES[k](f.file, f.text));
  }
  return out;
}
function report(hits) { return hits.map((h) => '  ' + h.file + ':' + h.line + '  [' + h.rule + ']  ' + h.snippet).join('\n'); }

module.exports = { LASSO_A, LASSO_B, ENV_SRC, PROD_DOMAINS, FROZEN_1, FROZEN_2, filesOf, visibleText, markupOnly, scriptText,
  scanInventory, scanEnvInclude, scanHosts, scanEscapers, scanInlineHandlers, scanMessaging, scanCopy, scanFrozen,
  scanControls, scanStorage, RULES, scanDirs, report };

// ── self-test: made-up snippets, each rule shown to pass the good and fail the bad ─────────
if (require.main === module) {
  let passed = 0, failed = 0;
  const ok = (c, m) => { if (c) passed++; else { failed++; console.log('  FAIL: ' + m); } };
  const F = 'layers/x/artifact/index.html', J = 'layers/x/artifact/x.js';
  const n = (rule, file, text) => RULES[rule](file, text).length;
  const page = (scripts, body) => '<!DOCTYPE html>\n<html><head></head><body>\n' + (body || '<p>Hi</p>') + '\n' + scripts + '\n</body></html>';
  const ENV = '<script src="../../../config/env.js"></script>';
  const AUTH = '<script src="../../../shared/fl-auth.js?v=1"></script>';

  // inventory: the real tree is fully owned, and a fake tree with an unowned layer fails
  ok(scanInventory().length === 0, 'inventory: every real layer is owned once: ' + JSON.stringify(scanInventory()));
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w608-'));
  for (const d of LASSO_A.concat(LASSO_B, ['brand-new-layer'])) { fs.mkdirSync(path.join(tmp, d, 'artifact'), { recursive: true }); fs.writeFileSync(path.join(tmp, d, 'artifact', 'index.html'), 'x'); }
  const inv = scanInventory(tmp);
  ok(inv.length === 1 && inv[0].file === 'layers/brand-new-layer', 'inventory: a new layer nobody owns fails');
  fs.rmSync(tmp, { recursive: true, force: true });
  ok(LASSO_A.filter((d) => LASSO_B.indexOf(d) >= 0).length === 0, 'inventory: the two sets do not overlap');

  // env-include
  ok(n('scanEnvInclude', F, page(ENV + '\n' + AUTH)) === 0, 'env-include: env.js first passes');
  ok(n('scanEnvInclude', F, page(AUTH + '\n' + ENV)) === 1, 'env-include: a shared/fl-auth.js include before config/env.js fails');
  ok(n('scanEnvInclude', F, page(AUTH)) === 1, 'env-include: no env.js fails');
  ok(n('scanEnvInclude', F, page('<script src="../../../config/env.js?v=2"></script>' + AUTH)) === 1, 'env-include: env.js with ?v= fails');
  ok(n('scanEnvInclude', F, page('<script>var a=1;</script>' + ENV + AUTH)) === 1, 'env-include: an inline script before env.js fails');
  ok(n('scanEnvInclude', J, 'window.FL_API_BASE = "x";') === 1, 'env-include: a tile setting FL_API_BASE fails');
  ok(n('scanEnvInclude', J, 'if (window.FL_API_BASE === "x") {}') === 0, 'env-include: reading FL_API_BASE passes');

  // hosts
  ok(n('scanHosts', J, "var u = 'https://api.foundationlayerhq.com/x';") === 1, "hosts: 'api.foundationlayerhq.com' fails");
  ok(n('scanHosts', J, "var u = 'https://x.supabase.co';") === 1, 'hosts: a supabase.co host fails');
  ok(n('scanHosts', J, "var u = 'https://fl-agent.fly.dev';") === 1, 'hosts: a fly.dev host fails');
  ok(n('scanHosts', J, "if(location.hostname==='tcc.echmanagement.services'){}") === 1, 'hosts: the production board host fails');
  ok(n('scanHosts', J, 'var u = location.origin + "/api";') === 0, 'hosts: the page origin passes');
  ok(n('scanHosts', 'layers/system-requirements/artifact/index.html', "  var DEFAULT_BOARD_HOST = 'tcc.echmanagement.services';") === 0, 'hosts: the one named default passes');
  ok(n('scanHosts', J, "  var DEFAULT_BOARD_HOST = 'tcc.echmanagement.services';") === 1, 'hosts: the same line in another file fails');

  // escaper
  const good = "function esc(s){ return String(s).replace(/[&<>\"']/g, function(c){ return M[c]; }); }";
  const noApos = "function esc(s){ return String(s).replace(/[&<>\"]/g, function(c){ return M[c]; }); }";
  ok(n('scanEscapers', J, good) === 0, 'escaper: five characters pass');
  ok(n('scanEscapers', J, noApos) === 1, 'escaper: an escaper without the apostrophe fails');
  ok(n('scanEscapers', J, "x.replace(/[\\s-]/g, '')") === 0, 'escaper: a class that is not an HTML escaper is ignored');
  const chainOk = "function esc(s){\n  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')\n    .replace(/\"/g, '&quot;').replace(/'/g, '&#39;');\n}";
  const chainNoApos = "function esc(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;'); }";
  ok(n('scanEscapers', J, chainOk) === 0, 'escaper: a chained escaper over two lines with all five passes');
  ok(n('scanEscapers', J, chainNoApos) === 1, 'escaper: a chained escaper without the apostrophe fails');
  ok(n('scanEscapers', J, "var t = s.replace(/</g, '&lt;');") === 1, 'escaper: a chain that maps only < fails');

  // inline-handler
  ok(n('scanInlineHandlers', J, "h += '<a onclick=\"flOpen(\\''+id+'\\')\">x</a>';") === 1, "inline-handler: onclick=\"flOpen(\\''+id+'\\')\" fails");
  ok(n('scanInlineHandlers', J, 'h += "<a onclick=\\"go(\'"+id+"\')\\">x</a>";') === 1, 'inline-handler: a double-quoted string breaking into the handler fails');
  ok(n('scanInlineHandlers', J, 'h += `<a onclick="go(${id})">x</a>`;') === 1, 'inline-handler: a template value in a handler fails');
  ok(n('scanInlineHandlers', J, "h += '<button onclick=\"flOpen(\\'calendar\\')\" title=\"'+esc(t)+'\">x</button>';") === 0, 'inline-handler: a static handler beside a data attribute passes');
  ok(n('scanInlineHandlers', F, '<button onclick="flOpen(\'calendar\')">Calendar</button>') === 0, 'inline-handler: static markup passes');
  ok(n('scanInlineHandlers', J, "h += '<a data-open=\"'+esc(id)+'\">x</a>';") === 0, 'inline-handler: a data-open attribute passes');
  ok(n('scanInlineHandlers', J, "b.setAttribute('onclick','flOpen(\"'+id+'\")');") === 1, "inline-handler: setAttribute('onclick', ...+id+...) fails");
  ok(n('scanInlineHandlers', J, "b.setAttribute('onclick', handler);") === 1, "inline-handler: setAttribute('onclick', a variable) fails");
  ok(n('scanInlineHandlers', J, "b.setAttribute('onclick', 'go()');") === 0, "inline-handler: setAttribute('onclick', one plain string) passes");
  ok(n('scanInlineHandlers', J, "h += '<a onclick=go('+id+')>x</a>';") === 1, 'inline-handler: an unquoted handler with a value fails');
  ok(n('scanInlineHandlers', F, '<button onclick=go()>Go</button>') === 0, 'inline-handler: an unquoted static handler passes');

  // messaging
  const LISTEN_OK = "window.addEventListener('message', function(e){ if (!e || e.origin !== location.origin || e.source !== window.parent) return; go(e.data); });";
  ok(n('scanMessaging', J, "window.parent.postMessage({type:'tcc:open-layer'}, '*');") === 1, "messaging: a postMessage with target '*' fails");
  ok(n('scanMessaging', J, "window.parent.postMessage({type:'tcc:open-layer', layer:id}, location.origin);") === 0, 'messaging: location.origin passes');
  ok(n('scanMessaging', J, "window.parent.postMessage({a:[1,2]}, window.location.origin);") === 0, 'messaging: window.location.origin passes');
  ok(n('scanMessaging', J, "window.parent.postMessage({a:1});") === 1, 'messaging: a post with no target fails');
  const OWN = "function ownOrigin(){ var o = window.location && window.location.origin; return (o && o !== 'null') ? o : '/'; }\n";
  ok(n('scanMessaging', J, OWN + "window.parent.postMessage({a:1}, ownOrigin());") === 0, 'messaging: the ownOrigin() helper passes');
  ok(n('scanMessaging', J, "function ownOrigin(){ return '*'; }\nwindow.parent.postMessage({a:1}, ownOrigin());") === 1, 'messaging: an ownOrigin() that answers * fails');
  ok(n('scanMessaging', J, "window.addEventListener('message', function(e){ var d=e.data||{}; go(d); });") === 1, 'messaging: a message listener with no origin check fails');
  ok(n('scanMessaging', J, "window.addEventListener('message', function(e){ if (e.source !== window.parent) return; go(); });") === 1, 'messaging: a source-only check fails');
  ok(n('scanMessaging', J, "window.addEventListener('message', function(e){ if (e && e.origin && e.origin !== location.origin) return; go(); });") === 1, 'messaging: a check that lets an empty origin through fails');
  ok(n('scanMessaging', J, LISTEN_OK) === 0, 'messaging: the origin and source check passes');
  ok(n('scanMessaging', J, "window.addEventListener('message', function(e){ if(!e || e.origin !== location.origin) return; go(); });") === 1, 'messaging: origin-only fails outside the five pages');
  ok(n('scanMessaging', J, "window.onmessage = function(e){};") === 1, 'messaging: onmessage= fails');
  ok(n('scanMessaging', J, "document.querySelectorAll('[data-view-section=\"'+op.target+'\"]');") === 1, 'messaging: an unchecked target in a selector fails');
  ok(n('scanMessaging', J, "if(!/^[\\w-]+$/.test(String(op.target))) return;\ndocument.querySelectorAll('[data-view-section=\"'+op.target+'\"]');") === 0, 'messaging: a checked target passes');
  ok(n('scanMessaging', J, "var sel = '[data-view-section=\"'+op.target+'\"]';\ndocument.querySelectorAll(sel);") === 1, 'messaging: an unchecked target built into a selector variable first fails');
  ok(n('scanMessaging', J, "var sel = op.target_type==='section' ? '[data-view-section=\"'+op.target+'\"]' : '[data-view-row=\"'+op.target+'\"]';") === 1, 'messaging: the two-way selector variable without the check fails');
  ok(n('scanMessaging', J, "if(!op || !/^[\\w-]+$/.test(String(op.target))) return;\nvar sel = '[data-view-section=\"'+op.target+'\"]';\ndocument.querySelectorAll(sel);") === 0, 'messaging: a checked target in a selector variable passes');

  // copy
  ok(n('scanCopy', F, page(ENV, '<p>Tracked as TD-123.</p>')) === 1, "copy: the visible text 'TD-123' fails");
  ok(n('scanCopy', F, page(ENV, '<p>Your rent roll.</p><!-- TD-123 -->')) === 0, 'copy: a comment is not visible');
  ok(n('scanCopy', F, page(ENV + '<script>var x = "W6-08"; // TD-1\n</script>', '<p>ok</p>')) === 0, 'copy: script text is not visible');
  ok(n('scanCopy', J, "el.textContent = 'This endpoint is a stub';") === 1, 'copy: developer words written to the screen fail');
  ok(n('scanCopy', J, "if (lvl === 'L2') go();") === 0, 'copy: a comparison is not shown');
  ok(n('scanCopy', J, "box.innerHTML = '<span class=\"x\">Saved.</span>';") === 0, 'copy: plain words pass');
  ok(n('scanCopy', F, page(ENV, '<p>Set FL_API_BASE first.</p>')) === 1, 'copy: a setting name on the screen fails');

  // frozen
  ok(n('scanFrozen', J, "say(\"You don't have access to any companies yet.\");") === 0, 'frozen: the exact sentence passes');
  ok(n('scanFrozen', J, "big('You don’t have access to any companies yet.', 'Ask the owner of this account to give you access.');") === 0, 'frozen: the curly apostrophe reads the same');
  ok(n('scanFrozen', J, "say('You do not have access to any companies.');") === 1, 'frozen: a reworded sentence fails');
  ok(n('scanFrozen', J, "say('Ask the owner of this account to give access to you.');") === 1, 'frozen: a reworded second sentence fails');

  // controls
  ok(n('scanControls', F, page(ENV, '<input id="q" placeholder="Search">')) === 1, 'controls: an <input> with only a placeholder fails');
  ok(n('scanControls', F, page(ENV, '<label for="q">Search</label><input id="q">')) === 0, 'controls: <label for> passes');
  ok(n('scanControls', F, page(ENV, '<label>Search <input id="q"></label>')) === 0, 'controls: a wrapping label passes');
  ok(n('scanControls', F, page(ENV, '<select aria-label="Property"></select><textarea aria-labelledby="h"></textarea>')) === 0, 'controls: aria-label / aria-labelledby pass');
  ok(n('scanControls', F, page(ENV, '<input type="hidden" id="h"><input type="button" value="Go">')) === 0, 'controls: hidden and button inputs are skipped');
  ok(n('scanControls', F, page(ENV, '<textarea></textarea><select></select>')) === 2, 'controls: an unlabeled select and textarea fail');
  ok(n('scanControls', F, page(ENV + "<script>var h='<input id=\"z\">';</script>", '<p>x</p>')) === 0, 'controls: markup inside a script is not static markup');

  // storage
  ok(n('scanStorage', J, "var v = localStorage.getItem('fl_reno_estimate_v1');") === 1, 'storage: a raw read fails');
  ok(n('scanStorage', J, "else { localStorage.setItem(K, v); } /* TD-264 fallback: no FLState */") === 0, 'storage: the marked fallback passes');
  ok(n('scanStorage', J, "var v = FLState.local('fl_reno_estimate_v1');") === 0, 'storage: FLState passes');

  // visibleText
  const vt = visibleText('<div>A&amp;B</div>\n<script>var x="hidden";</script><style>.a{}</style><!-- c --><p>Don’t</p>');
  ok(vt.indexOf('A&B') >= 0 && vt.indexOf('hidden') < 0 && vt.indexOf(".a{}") < 0 && vt.indexOf(' c ') < 0 && vt.indexOf("Don't") >= 0, 'visibleText drops script, style and comments and maps the curly apostrophe');
  ok(vt.split('\n').length === 2, 'visibleText keeps line breaks');
  ok(filesOf('sell-exit').some((f) => f.file === 'layers/sell-exit/artifact/index.html'), 'filesOf lists a layer page');
  ok(filesOf('maintenance').some((f) => f.file.endsWith('.js')), 'filesOf lists a layer script');

  console.log('w6_08_sweep_rules self-test: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
