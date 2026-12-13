#!/usr/bin/env node
/* tests/mini_dom.js — a small, dependency-free DOM for the board's node tests.

   The board is static vanilla JavaScript with no build step and no dependencies (builder rules), so its tests run on
   plain node. The shell (app.js, agents.js) needs a document to draw into: this file is that document — an HTML
   parser for innerHTML, a selector engine for querySelector(All)/closest/matches, attributes, classList, style,
   dataset, events with bubbling, focus, and the handful of other members the shell touches. It is NOT a browser:
   no layout, no CSS cascade, no script execution from markup. What it does implement is tested below.

   Use:      const { createDocument } = require('./mini_dom');  const doc = createDocument('<body>...</body>');
   Self-test: node tests/mini_dom.js      (exit 1 on any failure) */
'use strict';

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'textarea', 'title']);

function decode(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|#39);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k[0] === '#') return String.fromCodePoint(k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[k];
  });
}
function escText(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;'); }
function escAttr(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/ /g, '&nbsp;'); }

/* ── events ── */
class Event {
  constructor(type, init) {
    init = init || {};
    this.type = type; this.bubbles = !!init.bubbles; this.cancelable = !!init.cancelable;
    this.detail = init.detail; this.key = init.key; this.target = null; this.currentTarget = null;
    this.defaultPrevented = false; this._stop = false; this.persisted = !!init.persisted;
    Object.keys(init).forEach((k) => { if (!(k in this)) this[k] = init[k]; });
  }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
  stopImmediatePropagation() { this._stop = true; }
}
class CustomEvent extends Event {}

/* Capture is honoured the way a browser does it (W6B-INT): a listener added with `true` or { capture: true } runs
   on the way down, ancestors first, before any listener on the target; at the target capture listeners run before
   the others; on the way up only the non-capture listeners of each ancestor run. A window object that is not a
   mini_dom node (it only has _fire) is called on the way up, as before. */
function isCapture(opts) { return opts === true || !!(opts && typeof opts === 'object' && opts.capture); }
class EventTarget {
  constructor() { this._listeners = {}; this._capture = {}; }
  addEventListener(type, fn, opts) {
    if (typeof fn !== 'function') return;
    const cap = isCapture(opts), caps = this._capture[type] = this._capture[type] || [];
    const l = this._listeners[type] = this._listeners[type] || [];
    for (let i = 0; i < l.length; i++) if (l[i] === fn && (caps.indexOf(fn) >= 0) === cap) return;   // the same pair twice is one listener
    l.push(fn); if (cap) caps.push(fn);
  }
  removeEventListener(type, fn, opts) {
    const l = this._listeners[type], caps = this._capture[type] || [], cap = isCapture(opts);
    if (!l) return;
    const ci = caps.indexOf(fn);
    if ((ci >= 0) !== cap) return;
    const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1);
    if (ci >= 0) caps.splice(ci, 1);
  }
  // phase: 'capture' (only capture listeners), 'bubble' (only the others) or none (at the target: capture first)
  _fire(ev, phase) {
    ev.currentTarget = this;
    const all = (this._listeners[ev.type] || []).slice(), caps = (this._capture && this._capture[ev.type]) || [];
    const capFns = all.filter((fn) => caps.indexOf(fn) >= 0), rest = all.filter((fn) => caps.indexOf(fn) < 0);
    const run = phase === 'capture' ? capFns : phase === 'bubble' ? rest : capFns.concat(rest);
    for (const fn of run) { fn.call(this, ev); }
    if (phase === 'capture') return;
    const h = this['on' + ev.type];
    if (typeof h === 'function') h.call(this, ev);
  }
  dispatchEvent(ev) {
    ev.target = ev.target || this;
    const path = [];
    for (let n = this; n; n = n.parentNode || (n._isDocument ? n._window : null)) path.push(n);
    for (let i = path.length - 1; i > 0; i--) {
      const n = path[i];
      if (n instanceof EventTarget) { n._fire(ev, 'capture'); if (ev._stop) return !ev.defaultPrevented; }
    }
    this._fire(ev);
    for (let i = 1; i < path.length && ev.bubbles && !ev._stop; i++) path[i]._fire(ev, 'bubble');
    return !ev.defaultPrevented;
  }
}

/* ── nodes ── */
class Node extends EventTarget {
  constructor(doc) { super(); this.ownerDocument = doc; this.parentNode = null; this.childNodes = []; }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
  get nextSibling() { const p = this.parentNode; if (!p) return null; return p.childNodes[p.childNodes.indexOf(this) + 1] || null; }
  get previousSibling() { const p = this.parentNode; if (!p) return null; return p.childNodes[p.childNodes.indexOf(this) - 1] || null; }
  get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
  appendChild(n) { return this.insertBefore(n, null); }
  insertBefore(n, ref) {
    if (n.nodeType === 11) { n.childNodes.slice().forEach((c) => this.insertBefore(c, ref)); return n; }
    if (n.parentNode) n.parentNode.removeChild(n);
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i >= 0) this.childNodes.splice(i, 0, n); else this.childNodes.push(n);
    n.parentNode = this;
    return n;
  }
  removeChild(n) { const i = this.childNodes.indexOf(n); if (i >= 0) { this.childNodes.splice(i, 1); n.parentNode = null; } return n; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  append(...ns) { ns.forEach((n) => this.appendChild(typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n)); }
  contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this.childNodes.forEach((c) => { c.parentNode = null; }); this.childNodes = []; if (v !== '' && v != null) this.appendChild(this.ownerDocument.createTextNode(String(v))); }
}
class Text extends Node {
  constructor(doc, data) { super(doc); this.nodeType = 3; this.data = String(data); this.nodeName = '#text'; }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
  _html() { const p = this.parentNode; return p && p.localName && RAW.has(p.localName) ? this.data : escText(this.data); }
}
class Comment extends Node {
  constructor(doc, data) { super(doc); this.nodeType = 8; this.data = data; this.nodeName = '#comment'; }
  get textContent() { return ''; }
  _html() { return '<!--' + this.data + '-->'; }
}
class Fragment extends Node { constructor(doc) { super(doc); this.nodeType = 11; } }

function styleObject(el) {
  const props = {};
  const api = {
    setProperty(k, v) { props[k] = String(v); }, removeProperty(k) { delete props[k]; },
    getPropertyValue(k) { return props[k] || ''; },
  };
  const kebab = (k) => k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
  return new Proxy(api, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'cssText') return Object.keys(props).map((p) => p + ':' + props[p]).join(';');
      if (typeof k !== 'string') return undefined;
      return props[kebab(k)] || '';
    },
    set(t, k, v) {
      if (k === 'cssText') {
        Object.keys(props).forEach((p) => delete props[p]);
        String(v).split(';').forEach((d) => { const i = d.indexOf(':'); if (i > 0) props[d.slice(0, i).trim()] = d.slice(i + 1).trim(); });
        return true;
      }
      const kk = kebab(String(k));
      if (v === '' || v == null) delete props[kk]; else props[kk] = String(v);
      return true;
    },
  });
}

class Element extends Node {
  constructor(doc, tag) {
    super(doc);
    this.nodeType = 1; this.localName = String(tag).toLowerCase(); this.tagName = this.localName.toUpperCase();
    this.nodeName = this.tagName; this._attrs = new Map(); this.style = styleObject(this); this._value = null;
    this.checked = false;
  }
  getAttribute(n) { n = String(n).toLowerCase(); return this._attrs.has(n) ? this._attrs.get(n) : null; }
  setAttribute(n, v) {
    n = String(n).toLowerCase(); v = String(v);
    if (n === 'style') this.style.cssText = v;
    this._attrs.set(n, v);
  }
  hasAttribute(n) { return this._attrs.has(String(n).toLowerCase()); }
  removeAttribute(n) { this._attrs.delete(String(n).toLowerCase()); }
  toggleAttribute(n, force) { const has = this.hasAttribute(n); const on = force === undefined ? !has : !!force; if (on) this.setAttribute(n, ''); else this.removeAttribute(n); return on; }
  get attributes() { return Array.from(this._attrs, ([name, value]) => ({ name, value })); }
  get id() { return this.getAttribute('id') || ''; }
  set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') || ''; }
  set className(v) { this.setAttribute('class', v); }
  get classList() {
    const el = this;
    const list = () => el.className.split(/\s+/).filter(Boolean);
    const write = (a) => el.setAttribute('class', a.join(' '));
    return {
      add(...cs) { const a = list(); cs.forEach((c) => { if (a.indexOf(c) < 0) a.push(c); }); write(a); },
      remove(...cs) { write(list().filter((c) => cs.indexOf(c) < 0)); },
      contains(c) { return list().indexOf(c) >= 0; },
      toggle(c, force) { const has = list().indexOf(c) >= 0; const on = force === undefined ? !has : !!force; if (on) this.add(c); else this.remove(c); return on; },
      get length() { return list().length; },
    };
  }
  get dataset() {
    const el = this;
    const attr = (k) => 'data-' + String(k).replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
    return new Proxy({}, {
      get(t, k) { if (typeof k !== 'string') return undefined; const v = el.getAttribute(attr(k)); return v === null ? undefined : v; },
      set(t, k, v) { el.setAttribute(attr(k), v); return true; },
      deleteProperty(t, k) { el.removeAttribute(attr(k)); return true; },
    });
  }
  get children() { return new HTMLCollection(this.childNodes.filter((c) => c.nodeType === 1)); }
  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { const c = this.children; return c[c.length - 1] || null; }
  get nextElementSibling() { let n = this.nextSibling; while (n && n.nodeType !== 1) n = n.nextSibling; return n; }
  get previousElementSibling() { let n = this.previousSibling; while (n && n.nodeType !== 1) n = n.previousSibling; return n; }
  get innerHTML() { return this.childNodes.map((c) => (c.nodeType === 1 ? c.outerHTML : c._html())).join(''); }
  set innerHTML(html) {
    this.childNodes.forEach((c) => { c.parentNode = null; }); this.childNodes = [];
    parseInto(this, String(html == null ? '' : html));
  }
  get outerHTML() {
    const attrs = Array.from(this._attrs, ([k, v]) => ' ' + k + (v === '' ? '' : '="' + escAttr(v) + '"')).join('');
    if (VOID.has(this.localName)) return '<' + this.localName + attrs + '>';
    return '<' + this.localName + attrs + '>' + this.innerHTML + '</' + this.localName + '>';
  }
  insertAdjacentHTML(pos, html) {
    const frag = new Fragment(this.ownerDocument); parseInto(frag, String(html));
    const p = String(pos).toLowerCase();
    if (p === 'beforeend') this.appendChild(frag);
    else if (p === 'afterbegin') this.insertBefore(frag, this.firstChild);
    else if (p === 'beforebegin' && this.parentNode) this.parentNode.insertBefore(frag, this);
    else if (p === 'afterend' && this.parentNode) this.parentNode.insertBefore(frag, this.nextSibling);
  }
  get innerText() { return this.textContent; }
  set innerText(v) { this.textContent = v; }
  get value() {
    if (this._value !== null) return this._value;
    if (this.localName === 'textarea') return this.textContent;
    if (this.localName === 'select') { const o = this.querySelector('option[selected]') || this.querySelector('option'); return o ? (o.getAttribute('value') !== null ? o.getAttribute('value') : o.textContent) : ''; }
    return this.getAttribute('value') || '';
  }
  set value(v) { this._value = String(v); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get type() { return this.getAttribute('type') || (this.localName === 'button' ? 'submit' : this.localName === 'input' ? 'text' : ''); }
  set type(v) { this.setAttribute('type', v); }
  get href() { return this.getAttribute('href') || ''; }
  set href(v) { this.setAttribute('href', v); }
  get src() { return this.getAttribute('src') || ''; }
  set src(v) { this.setAttribute('src', v); }
  get name() { return this.getAttribute('name') || ''; }
  set name(v) { this.setAttribute('name', v); }
  get title() { return this.getAttribute('title') || ''; }
  set title(v) { this.setAttribute('title', v); }
  get placeholder() { return this.getAttribute('placeholder') || ''; }
  get scrollHeight() { return 0; }
  get offsetHeight() { return 0; }
  get contentWindow() { return null; }
  focus() { if (focusable(this)) this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  select() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  click() { if (this.disabled) return; this.dispatchEvent(new Event('click', { bubbles: true, cancelable: true })); }
  matches(sel) { return parseSelectorList(sel).some((s) => matchComplex(this, s)); }
  closest(sel) { const list = parseSelectorList(sel); for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (list.some((s) => matchComplex(n, s))) return n; return null; }
  querySelectorAll(sel) { return new NodeList(matchAll(this, sel)); }
  querySelector(sel) { return matchAll(this, sel)[0] || null; }
  getElementsByTagName(t) { return new HTMLCollection(matchAll(this, String(t).toLowerCase())); }
  getElementsByClassName(c) { return new HTMLCollection(matchAll(this, String(c).trim().split(/\s+/).map((x) => '.' + x).join(''))); }
}

/* ── the collections a real browser hands back (review C-5) ──
   querySelectorAll gives a static NodeList: index, length, item(), forEach, iteration — and NO
   map / filter / some / every. children and getElementsBy* give an HTMLCollection: index, length,
   item(), namedItem(), iteration — and not even forEach. Returning plain Arrays let code that
   would throw in the browser pass here. */
class NodeList {
  constructor(items) { items.forEach((n, i) => { this[i] = n; }); Object.defineProperty(this, 'length', { value: items.length }); }
  item(i) { return this[i] || null; }
  forEach(fn, thisArg) { for (let i = 0; i < this.length; i++) fn.call(thisArg, this[i], i, this); }
  entries() { return Array.prototype.entries.call(this); }
  keys() { return Array.prototype.keys.call(this); }
  values() { return Array.prototype.values.call(this); }
  [Symbol.iterator]() { return Array.prototype.values.call(this); }
}
class HTMLCollection {
  constructor(items) { items.forEach((n, i) => { this[i] = n; }); Object.defineProperty(this, 'length', { value: items.length }); }
  item(i) { return this[i] || null; }
  namedItem(name) { for (let i = 0; i < this.length; i++) if (this[i].id === name || this[i].getAttribute('name') === name) return this[i]; return null; }
  [Symbol.iterator]() { return Array.prototype.values.call(this); }
}

/* What a browser lets focus() land on: not inside an [inert] or [hidden] subtree, not under an
   inline display:none, and focusable at all (a form control that is not disabled, a link with an
   href, or anything with a tabindex / contenteditable). Anything else: focus() does nothing. */
function focusable(el) {
  for (let n = el; n && n.nodeType === 1; n = n.parentNode) {
    if (n.hasAttribute('inert') || n.hasAttribute('hidden') || n.style.display === 'none') return false;
  }
  if (!el.ownerDocument.documentElement.contains(el)) return false;
  if (el.hasAttribute('tabindex') || el.hasAttribute('contenteditable')) return true;
  const t = el.localName;
  if (t === 'input') return !el.disabled && el.type !== 'hidden';
  if (t === 'button' || t === 'select' || t === 'textarea') return !el.disabled;
  if (t === 'a' || t === 'area') return el.hasAttribute('href');
  return false;
}

function walk(root, fn) { for (const c of root.childNodes) if (c.nodeType === 1) { fn(c); walk(c, fn); } }
function matchAll(root, sel) { const list = parseSelectorList(sel); const out = []; walk(root, (n) => { if (list.some((s) => matchComplex(n, s))) out.push(n); }); return out; }

/* ── HTML parsing (enough for markup the shell writes) ── */
function parseInto(parent, html) {
  const doc = parent.ownerDocument || parent;
  const stack = [parent];
  const top = () => stack[stack.length - 1];
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { top().appendChild(doc.createTextNode(decode(html.slice(i)))); break; }
    if (lt > i) top().appendChild(doc.createTextNode(decode(html.slice(i, lt))));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4); const stop = end < 0 ? n : end;
      top().appendChild(new Comment(doc, html.slice(lt + 4, stop))); i = end < 0 ? n : end + 3; continue;
    }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') { const gt = html.indexOf('>', lt); i = gt < 0 ? n : gt + 1; continue; }
    if (html[lt + 1] === '/') {
      const gt = html.indexOf('>', lt); const name = html.slice(lt + 2, gt < 0 ? n : gt).trim().toLowerCase();
      for (let k = stack.length - 1; k > 0; k--) if (stack[k].localName === name) { stack.length = k; break; }
      i = gt < 0 ? n : gt + 1; continue;
    }
    const m = /^<([A-Za-z][A-Za-z0-9-]*)/.exec(html.slice(lt, lt + 64));
    if (!m) { top().appendChild(doc.createTextNode('<')); i = lt + 1; continue; }
    // read attributes up to the closing '>' (respecting quotes)
    let j = lt + m[0].length; const attrs = []; let selfClose = false;
    while (j < n) {
      while (j < n && /\s/.test(html[j])) j++;
      if (html[j] === '>') { j++; break; }
      if (html[j] === '/' && html[j + 1] === '>') { selfClose = true; j += 2; break; }
      const am = /^([^\s=>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/.exec(html.slice(j));
      if (!am) { j++; continue; }
      attrs.push([am[1].toLowerCase(), am[2] !== undefined ? am[2] : am[3] !== undefined ? am[3] : am[4] !== undefined ? am[4] : '']);
      j += am[0].length;
    }
    const el = doc.createElement(m[1]);
    attrs.forEach(([k, v]) => el.setAttribute(k, decode(v)));
    top().appendChild(el);
    i = j;
    if (RAW.has(el.localName) && !selfClose) {
      const close = html.toLowerCase().indexOf('</' + el.localName, i); const stop = close < 0 ? n : close;
      if (stop > i) el.appendChild(doc.createTextNode(el.localName === 'textarea' || el.localName === 'title' ? decode(html.slice(i, stop)) : html.slice(i, stop)));
      const gt = close < 0 ? n : html.indexOf('>', close); i = gt < 0 ? n : gt + 1; continue;
    }
    if (!selfClose && !VOID.has(el.localName)) stack.push(el);
  }
}

/* ── selectors: lists, compounds (tag * #id .class [attr] [attr=v] [attr^=v] [attr$=v] [attr*=v] [attr~=v] :not()),
   descendant and child combinators ── */
function parseSelectorList(sel) { return splitTop(String(sel), ',').map((s) => parseComplex(s.trim())).filter((s) => s.length); }
function splitTop(s, ch) {
  const out = []; let depth = 0, quote = null, cur = '';
  for (const c of s) {
    if (quote) { if (c === quote) quote = null; cur += c; continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === '(' || c === '[') depth++; if (c === ')' || c === ']') depth--;
    if (c === ch && depth === 0) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur); return out;
}
function parseComplex(s) {
  const parts = []; let comb = ' ';
  const toks = s.replace(/\s*>\s*/g, ' > ').match(/(?:[^\s"'[\]()]+|\[[^\]]*\]|\([^)]*\)|"[^"]*"|'[^']*')+|>/g) || [];
  for (const t of toks) { if (t === '>') { comb = '>'; continue; } parts.push({ comb, cmp: parseCompound(t) }); comb = ' '; }
  return parts;
}
function parseCompound(t) {
  const c = { tag: null, ids: [], classes: [], attrs: [], nots: [] };
  const re = /(\*)|([A-Za-z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[\s*([\w-]+)\s*(?:([~^$*|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\s*\]|:not\(([^)]*)\)/g;
  let m;
  while ((m = re.exec(t))) {
    if (m[2]) c.tag = m[2].toLowerCase();
    else if (m[3]) c.ids.push(m[3]);
    else if (m[4]) c.classes.push(m[4]);
    else if (m[5]) c.attrs.push({ name: m[5].toLowerCase(), op: m[6] || null, val: m[7] !== undefined ? m[7] : m[8] !== undefined ? m[8] : m[9] });
    else if (m[10] !== undefined) c.nots.push(parseCompound(m[10]));
  }
  return c;
}
function matchCompound(el, c) {
  if (el.nodeType !== 1) return false;
  if (c.tag && el.localName !== c.tag) return false;
  for (const id of c.ids) if (el.id !== id) return false;
  if (c.classes.length) { const cl = el.className.split(/\s+/); for (const x of c.classes) if (cl.indexOf(x) < 0) return false; }
  for (const a of c.attrs) {
    const v = el.getAttribute(a.name);
    if (v === null) return false;
    if (!a.op) continue;
    if (a.op === '=' && v !== a.val) return false;
    if (a.op === '^=' && !v.startsWith(a.val)) return false;
    if (a.op === '$=' && !v.endsWith(a.val)) return false;
    if (a.op === '*=' && v.indexOf(a.val) < 0) return false;
    if (a.op === '~=' && v.split(/\s+/).indexOf(a.val) < 0) return false;
    if (a.op === '|=' && !(v === a.val || v.startsWith(a.val + '-'))) return false;
  }
  for (const nc of c.nots) if (matchCompound(el, nc)) return false;
  return true;
}
function matchComplex(el, parts) {
  let k = parts.length - 1;
  if (!matchCompound(el, parts[k].cmp)) return false;
  let node = el;
  while (k > 0) {
    const comb = parts[k].comb; k--;
    if (comb === '>') { node = node.parentNode; if (!node || !matchCompound(node, parts[k].cmp)) return false; }
    else { node = node.parentNode; while (node && node.nodeType === 1 && !matchCompound(node, parts[k].cmp)) node = node.parentNode; if (!node || node.nodeType !== 1) return false; }
  }
  return true;
}

/* ── the document ── */
class Document extends Node {
  constructor() {
    super(null);
    this.ownerDocument = this; this.nodeType = 9; this._isDocument = true; this._window = null;
    this.readyState = 'complete'; this.visibilityState = 'visible'; this.cookie = ''; this.title = '';
    this.documentElement = this.createElement('html');
    this.head = this.createElement('head'); this.body = this.createElement('body');
    this.documentElement.appendChild(this.head); this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
  }
  createElement(t) { return new Element(this, t); }
  createElementNS(ns, t) { return new Element(this, t); }
  createTextNode(s) { return new Text(this, s); }
  createDocumentFragment() { return new Fragment(this); }
  getElementById(id) { let hit = null; walk(this, (n) => { if (!hit && n.id === String(id)) hit = n; }); return hit; }
  querySelectorAll(sel) { return new NodeList(matchAll(this, sel)); }
  querySelector(sel) { return matchAll(this, sel)[0] || null; }
  getElementsByTagName(t) { return new HTMLCollection(matchAll(this, String(t).toLowerCase())); }
}

function createDocument(bodyHtml) {
  const doc = new Document();
  if (bodyHtml) doc.body.innerHTML = bodyHtml;
  return doc;
}

module.exports = { createDocument, Event, CustomEvent, EventTarget, Document, Element, NodeList, HTMLCollection };

/* ── self-test ── */
if (require.main === module) {
  let passed = 0, failed = 0;
  const ok = (c, m) => { if (c) passed++; else { failed++; console.log('  FAIL: ' + m); } };
  const doc = createDocument('<div class="wrap"><main id="home"></main><button id="b" type="button">Go</button></div>');
  const home = doc.getElementById('home');
  home.innerHTML = '<section class="grp grp-locked" data-group="market"><button class="grp-head" data-setup-area="market">' +
    '<span class="grp-label">Market &amp; Deals</span></button></section>' +
    '<section class="grp" data-group="admin"><div class="grp-body"><div class="gridA"><button class="art" data-tile="x">' +
    '<svg width="10"><circle r="1"/><path d="M0"/></svg><b>X</b></button><img src="a.png"><input id="in" value="v"></div></div></section>' +
    '<!-- note --><script>if (a < b) {}</script><textarea id="ta">a &lt; b</textarea>';
  ok(doc.querySelectorAll('section.grp').length === 2, 'two sections');
  ok(doc.querySelectorAll('[data-setup-area]').length === 1, 'attribute presence');
  ok(doc.querySelectorAll('.grp[data-group="admin"] [data-tile]').length === 1, 'descendant + attribute value');
  ok(doc.querySelectorAll('section > .grp-body > .gridA > button').length === 1, 'child combinators');
  ok(doc.querySelectorAll('section:not(.grp-locked)').length === 1, ':not()');
  ok(doc.querySelectorAll('section.grp-locked, #b').length === 2, 'selector lists');
  ok(doc.querySelector('.grp-label').textContent === 'Market & Deals', 'entities decoded in text');
  ok(doc.querySelector('svg b') === null && doc.querySelector('button.art b').textContent === 'X', 'self-closing svg children do not swallow siblings');
  ok(doc.getElementById('in').value === 'v', 'input value from attribute');
  ok(doc.querySelector('script').textContent === 'if (a < b) {}', 'raw text in script');
  ok(doc.getElementById('ta').value === 'a < b', 'textarea value decoded');
  ok(home.innerHTML.indexOf('&amp;') > 0 && home.innerHTML.indexOf('<img src="a.png">') > 0, 'serializes with escaping, void tags unclosed');
  const btn = doc.getElementById('b');
  let clicks = 0, delegated = null;
  btn.onclick = () => clicks++;
  btn.addEventListener('click', () => clicks++);
  doc.addEventListener('click', (e) => { delegated = e.target.closest('.wrap'); });
  btn.click();
  ok(clicks === 2 && delegated && delegated.className === 'wrap', 'click runs onclick + listeners and bubbles to the document');
  {
    const order = [];
    const bubbleFn = () => order.push('doc-bubble');
    doc.addEventListener('keydown', bubbleFn);                                   // added first, but bubble phase
    btn.addEventListener('keydown', () => order.push('target'));
    btn.addEventListener('keydown', () => order.push('target-capture'), true);
    doc.addEventListener('keydown', () => order.push('doc-capture'), { capture: true });
    btn.dispatchEvent(new Event('keydown', { bubbles: true }));
    ok(order.join(',') === 'doc-capture,target-capture,target,doc-bubble', 'capture runs ancestors first, then the target, then bubbling (' + order.join(',') + ')');
    doc.removeEventListener('keydown', bubbleFn, true);                          // wrong phase: not removed
    order.length = 0; btn.dispatchEvent(new Event('keydown', { bubbles: true }));
    ok(order.indexOf('doc-bubble') >= 0, 'removeEventListener with the wrong capture flag leaves the listener');
    doc.removeEventListener('keydown', bubbleFn);
    order.length = 0; btn.dispatchEvent(new Event('keydown', { bubbles: true }));
    ok(order.indexOf('doc-bubble') < 0, 'removeEventListener with the right flag removes it');
  }
  btn.classList.add('on'); btn.classList.toggle('x'); btn.classList.toggle('x'); btn.classList.remove('nope');
  ok(btn.className === 'on' && btn.classList.contains('on'), 'classList');
  btn.style.display = 'none'; btn.style.cssText = 'color:red;display:block';
  ok(btn.style.display === 'block' && btn.style.color === 'red', 'style cssText + properties');
  btn.dataset.touched = '1';
  ok(btn.getAttribute('data-touched') === '1' && btn.dataset.touched === '1', 'dataset');
  const extra = doc.createElement('div'); extra.id = 'gate'; doc.body.appendChild(extra);
  ok(doc.getElementById('gate') === extra && doc.body.contains(extra), 'append + getElementById');
  extra.remove();
  ok(doc.getElementById('gate') === null && !doc.body.contains(extra), 'remove');
  extra.insertAdjacentHTML('beforeend', '<p class="a">1</p><p class="a">2</p>');
  ok(extra.querySelectorAll('p.a').length === 2, 'insertAdjacentHTML');
  btn.focus();
  ok(doc.activeElement === btn, 'focus');
  ok(Array.from(doc.body.children).length === 1 && doc.body.children[0].className === 'wrap', 'children');
  // review C-5: the collections are a browser's, not Arrays — code that would throw there throws here
  const nl = doc.querySelectorAll('section.grp');
  ok(nl instanceof NodeList && typeof nl.forEach === 'function' && nl.item(1) === nl[1], 'querySelectorAll is a NodeList with forEach and item()');
  ok(['map', 'filter', 'some', 'every', 'indexOf'].every((m) => nl[m] === undefined), 'a NodeList has no Array methods');
  ok(Array.from(nl).length === 2 && [...nl].length === 2, 'a NodeList is iterable');
  const hc = doc.body.children;
  ok(hc instanceof HTMLCollection && hc.forEach === undefined && hc.map === undefined, 'children is an HTMLCollection with no forEach or map');
  ok(doc.getElementsByTagName('section') instanceof HTMLCollection && doc.getElementsByTagName('section').length === 2, 'getElementsByTagName is an HTMLCollection');
  let threw = false; try { doc.querySelectorAll('section').map((x) => x); } catch (e) { threw = true; }
  ok(threw, 'querySelectorAll(...).map throws, as in a browser');
  threw = false; try { doc.body.children.forEach(() => {}); } catch (e) { threw = true; }
  ok(threw, 'children.forEach throws, as in a browser');
  // review C-5: focus() refuses what a browser would not focus
  doc.body.insertAdjacentHTML('beforeend', '<div id="inr" inert><input id="f-inert"></div><div id="hid" hidden><input id="f-hidden"></div>' +
    '<div style="display:none"><input id="f-none"></div><div id="plain">x</div><input id="f-dis" disabled><input id="f-ok"><div id="f-tab" tabindex="0"></div>');
  btn.focus();
  ['f-inert', 'f-hidden', 'f-none', 'plain', 'f-dis'].forEach((id) => { doc.getElementById(id).focus(); ok(doc.activeElement === btn, 'focus() refuses #' + id); });
  const loose = doc.createElement('input'); loose.focus(); ok(doc.activeElement === btn, 'focus() refuses a detached element');
  doc.getElementById('f-ok').focus(); ok(doc.activeElement.id === 'f-ok', 'focus() lands on a plain input');
  doc.getElementById('f-tab').focus(); ok(doc.activeElement.id === 'f-tab', 'focus() lands on a tabindex element');
  console.log(`mini_dom self-test: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
