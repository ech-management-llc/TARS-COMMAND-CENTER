'use strict';
/* tests/_html_scan.js — small, regex-free HTML scanning helpers for the board tests. No dependencies.

   Every tag-name match is case-insensitive, an end tag may carry whitespace before its '>' ('</script >'),
   attributes may be double-quoted, single-quoted or bare, and a script with no end tag runs to the end.

     scriptTags(html)            every '<script ...>' opening tag anywhere in the text (also inside another
                                 script's body) -> [{ start, end, attrs: [{name, value}], src }]
     scriptBlocks(html)          every script element in document order -> [{ start, end, attrs, src, body, closed }]
     inlineScriptBodies(html)    bodies of the script elements that have no src attribute
     stripScripts(html)          html with every script element removed; loops until no '<script' is left
     tags(html)                  every start tag -> [{ name, attrs }]; skips comments and the raw text inside
                                 script and style elements (use inlineHandlerNames for script text)
     hasInlineHandler(html, allow)   true when a start tag carries an on* attribute that is not in allow
     inlineHandlerNames(text, allow) on* handler attributes written into any text (markup or markup inside a
                                 JavaScript string), lower-cased, minus allow
     scriptSrcHosts(html, base)  the lower-cased host name of every script src, resolved against base
     hostTokens(text)            every host-name-shaped word in the text (letters, digits, '.', '-'), lower-cased
     hostIsOrUnder(host, domain) host equals domain or is a subdomain of it

   This file is a helper, not a test; tests/run.js runs every .js file here, so run on its own it only
   says so and exits 0. Its own tests are in tests/w5_html_scan.test.js. */

function isSpace(c) { return c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f'; }
function isLetter(c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'); }
function isHostChar(c) { return isLetter(c) || (c >= '0' && c <= '9') || c === '.' || c === '-'; }

// Read attributes from html starting at i (just after the tag name) up to the closing '>'.
// Returns { attrs, end } where end is the index just past '>' (or html.length when the tag never closes).
function readAttrs(html, i) {
  const attrs = [];
  const n = html.length;
  while (i < n) {
    const c = html[i];
    if (c === '>') return { attrs, end: i + 1 };
    if (isSpace(c) || c === '/') { i++; continue; }
    let j = i;
    while (j < n && !isSpace(html[j]) && html[j] !== '>' && html[j] !== '=' && !(html[j] === '/' && j > i)) j++;
    if (j === i) j = i + 1;   // a stray '=' with no name: take it as a one-character name and move on
    const name = html.slice(i, j).toLowerCase();
    let k = j;
    while (k < n && isSpace(html[k])) k++;
    let value = null;
    if (k < n && html[k] === '=') {
      k++;
      while (k < n && isSpace(html[k])) k++;
      const q = html[k];
      if (q === '"' || q === "'") {
        const close = html.indexOf(q, k + 1);
        const stop = close < 0 ? n : close;
        value = html.slice(k + 1, stop);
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
    attrs.push({ name, value });
  }
  return { attrs, end: n };
}

function attr(attrs, name) {
  for (const a of attrs) if (a.name === name) return a.value === null ? '' : a.value;
  return null;
}

// Is there a tag named `name` starting at i? ('<' + name, then whitespace, '/', '>' or the end of the text)
function tagAt(lower, i, name) {
  if (!lower.startsWith('<' + name, i)) return false;
  const c = lower[i + 1 + name.length];
  return c === undefined || isSpace(c) || c === '/' || c === '>';
}
function findOpen(lower, name, from) {
  let i = lower.indexOf('<' + name, from);
  while (i >= 0 && !tagAt(lower, i, name)) i = lower.indexOf('<' + name, i + 1);
  return i;
}
// The next end tag '</name' (then whitespace, '/' or '>') at or after from -> { start, end } or null.
function findClose(lower, name, from) {
  let i = lower.indexOf('</' + name, from);
  while (i >= 0) {
    const c = lower[i + 2 + name.length];
    if (c === undefined || isSpace(c) || c === '/' || c === '>') {
      const gt = lower.indexOf('>', i);
      return { start: i, end: gt < 0 ? lower.length : gt + 1 };
    }
    i = lower.indexOf('</' + name, i + 1);
  }
  return null;
}

function scriptTags(html) {
  const lower = String(html).toLowerCase();
  const out = [];
  let i = findOpen(lower, 'script', 0);
  while (i >= 0) {
    const r = readAttrs(html, i + 7);
    out.push({ start: i, end: r.end, attrs: r.attrs, src: attr(r.attrs, 'src') });
    i = findOpen(lower, 'script', i + 1);
  }
  return out;
}

function scriptBlocks(html) {
  html = String(html);
  const lower = html.toLowerCase();
  const out = [];
  let pos = 0;
  for (;;) {
    const i = findOpen(lower, 'script', pos);
    if (i < 0) break;
    const r = readAttrs(html, i + 7);
    const close = findClose(lower, 'script', r.end);
    const bodyEnd = close ? close.start : html.length;
    const end = close ? close.end : html.length;
    out.push({ start: i, end, attrs: r.attrs, src: attr(r.attrs, 'src'), body: html.slice(r.end, bodyEnd), closed: !!close });
    pos = end > i ? end : i + 1;
  }
  return out;
}

function inlineScriptBodies(html) {
  return scriptBlocks(html).filter((b) => b.src === null).map((b) => b.body);
}

function stripScripts(html) {
  let s = String(html);
  for (;;) {
    const lower = s.toLowerCase();
    const i = lower.indexOf('<script');   // any '<script', whatever follows it
    if (i < 0) return s;
    const close = findClose(lower, 'script', i + 7);
    s = s.slice(0, i) + (close ? s.slice(close.end) : '');
  }
}

function tags(html) {
  html = String(html);
  const out = [];
  const n = html.length;
  let i = html.indexOf('<');
  while (i >= 0 && i < n) {
    if (html.startsWith('<!--', i)) {
      const e = html.indexOf('-->', i + 4);
      if (e < 0) break;
      i = html.indexOf('<', e + 3);
      continue;
    }
    if (isLetter(html[i + 1] || '')) {
      let j = i + 1;
      while (j < n && !isSpace(html[j]) && html[j] !== '>' && html[j] !== '/') j++;
      const r = readAttrs(html, j);
      const name = html.slice(i + 1, j).toLowerCase();
      out.push({ name, attrs: r.attrs });
      let next = r.end;
      if (name === 'script' || name === 'style') {   // raw text: its '<' are not tags; skip to the end tag
        const close = findClose(html.toLowerCase(), name, r.end);
        next = close ? close.start : n;
      }
      i = html.indexOf('<', next);
    } else {
      i = html.indexOf('<', i + 1);
    }
  }
  return out;
}

function lowerSet(allow) { return new Set((allow || []).map((a) => String(a).toLowerCase())); }

function hasInlineHandler(html, allow) {
  const ok = lowerSet(allow);
  return tags(html).some((t) => t.attrs.some((a) => a.name.length > 2 && a.name.startsWith('on') && !ok.has(a.name)));
}

// on<letters> preceded by whitespace, '/', or a quote, then '=' (optional whitespace around it), then an
// optional backslash and a quote; or, with no whitespace around '=', a bare value (onerror=alert(1)).
function inlineHandlerNames(text, allow) {
  text = String(text);
  const ok = lowerSet(allow);
  const out = [];
  const n = text.length;
  for (let i = 0; i + 2 < n; i++) {
    const p = text[i];
    if (!(isSpace(p) || p === '/' || p === '"' || p === "'")) continue;
    if (text.slice(i + 1, i + 3).toLowerCase() !== 'on') continue;
    let j = i + 3;
    while (j < n && isLetter(text[j])) j++;
    if (j === i + 3) continue;
    const name = text.slice(i + 1, j).toLowerCase();
    let k = j;
    while (k < n && isSpace(text[k])) k++;
    if (text[k] !== '=') continue;
    const spacedBefore = k > j;
    k++;
    let m = k;
    while (m < n && isSpace(text[m])) m++;
    const spacedAfter = m > k;
    if (text[m] === '\\') m++;
    const q = text[m];
    const quoted = q === '"' || q === "'" || q === '`';
    const bare = !spacedBefore && !spacedAfter && m === k && q !== undefined && !isSpace(q) && q !== '=' && q !== '>';
    if ((quoted || bare) && !ok.has(name)) out.push(name);
  }
  return out;
}

function scriptSrcHosts(html, base) {
  return scriptTags(html).filter((t) => t.src !== null).map((t) => {
    try { return new URL(t.src.trim(), base).hostname.toLowerCase(); } catch (e) { return '(invalid)'; }
  });
}

function hostTokens(text) {
  text = String(text);
  const out = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (!isHostChar(text[i])) { i++; continue; }
    let j = i;
    while (j < n && isHostChar(text[j])) j++;
    let a = i, b = j;
    while (a < b && (text[a] === '.' || text[a] === '-')) a++;
    while (b > a && (text[b - 1] === '.' || text[b - 1] === '-')) b--;
    const w = text.slice(a, b).toLowerCase();
    if (w.indexOf('.') > 0) out.push(w);
    i = j;
  }
  return out;
}

function hostIsOrUnder(host, domain) {
  host = String(host).toLowerCase();
  domain = String(domain).toLowerCase();
  return host === domain || host.endsWith('.' + domain);
}

module.exports = { scriptTags, scriptBlocks, inlineScriptBodies, stripScripts, tags, hasInlineHandler,
  inlineHandlerNames, scriptSrcHosts, hostTokens, hostIsOrUnder };

if (require.main === module) {
  console.log('tests/_html_scan.js is a helper module (its tests: tests/w5_html_scan.test.js); nothing to run here');
}
