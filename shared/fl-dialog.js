/* ════════════════════════════════════════════════════════════════
   fl-dialog.js — the board's one modal-dialog helper (W6-09 accessibility)

   window.FLDialog = { open(el, opts), close(el), isOpen(el), top() }
     opts = { labelledBy: 'id-of-the-title', initialFocus: element or selector, onClose: fn }

   open(el)   el becomes a real dialog: role=dialog, aria-modal=true, aria-labelledby. The element that had focus is
              kept as the place focus goes back to. Every other child of <body> (not a SCRIPT, not already inert)
              gets the inert attribute, and only the nodes set here are remembered, so closing never lifts an inert
              someone else set (the sign-in form does the same, app.js renderLoginGate). Focus moves to
              opts.initialFocus, else the first control inside, else the dialog itself. Opening a dialog that is
              already open does not stack it twice: it only moves focus again.
   close(el)  el leaves the stack; the inert it set is lifted, except on nodes a dialog still open covers; the
              dialog left on top is made modal again (re-applied). Focus goes back where it was, if that element is
              still in the page.
   Keys       one keydown listener on the document (capture phase). Tab and Shift+Tab wrap inside the top dialog.
              Escape closes the top dialog only (its onClose runs; the page's own close does the visual part) and
              marks the event handled (preventDefault), so the page's Escape listener stands down. While the sign-in
              form (#login-gate) is up, both keys are left to it: the form owns Escape (app.js).
   Kept       body children a dialog never makes inert and never pulls focus away from: the sign-in form
              (#login-gate), the tester's "Report an issue" button and card (#fl-report-btn, #fl-report-modal, fl-auth.js)
              and anything marked data-fl-dialog-keep (the board's #board-status line, so what it says while a dialog is
              open is still read out). Tab inside the top dialog also reaches a kept control that is showing; while the
              report card is open, both keys are left to it (fl-auth.js closes it on Escape; the tile under it stays).
   Sign-in    a dialog opened while #login-gate is up is put on the stack but waits: nothing is made inert and focus stays
              in the form. resume() (called by the form when it goes, app.js) makes it modal and moves focus into it.

   Plain IIFE, no dependencies. The focusable list is computed in JS (a simple tag list, then filtered), so the
   tests' mini_dom runs it too. Nothing here changes what the board shows or does; it is attributes and focus. */
(function () {
  if (window.FLDialog) return;

  var stack = [];   // [{ el, ret, covered: [nodes this dialog made inert], onClose }]
  var SEL = 'button, a, input, select, textarea, iframe, [tabindex]';

  function find(el) {
    for (var i = 0; i < stack.length; i++) if (stack[i].el === el) return i;
    return -1;
  }
  function gateUp() { return !!document.getElementById('login-gate'); }
  function kept(n) {
    if (!n || n.nodeType !== 1) return false;
    return n.id === 'login-gate' || n.id === 'fl-report-btn' || n.id === 'fl-report-modal' ||
      n.hasAttribute('data-fl-dialog-keep');
  }
  function reportOpen() {
    var m = document.getElementById('fl-report-modal');
    return !!(m && m.classList && m.classList.contains('open'));
  }
  // Kept body children that are showing (the report card only while it is open).
  function keptShowing() {
    var out = [], kids = document.body.children;
    for (var i = 0; i < kids.length; i++) {
      var n = kids[i];
      if (!kept(n) || n.id === 'login-gate') continue;
      if (n.id === 'fl-report-modal' && !reportOpen()) continue;
      if (n.hasAttribute('hidden') || n.hasAttribute('inert') || (n.style && n.style.display === 'none')) continue;
      out.push(n);
    }
    return out;
  }
  function inKept(a) {
    var ks = keptShowing();
    for (var i = 0; i < ks.length; i++) if (ks[i] === a || ks[i].contains(a)) return true;
    return false;
  }

  // Can Tab land here? Not disabled, not hidden (the hidden attribute, an inline display:none or an inert subtree up
  // to the dialog), a link only with an href, never a hidden input, never tabindex=-1. In a browser an element the
  // stylesheet hides has no client rects; mini_dom has no layout, so that check is skipped there.
  function canTab(n, root) {
    var tag = n.tagName;
    if (n.disabled) return false;
    if (tag === 'INPUT' && String(n.type).toLowerCase() === 'hidden') return false;
    if (tag === 'A' && !n.hasAttribute('href')) return false;
    if (n.getAttribute('tabindex') === '-1') return false;
    for (var p = n; p && p !== root.parentNode; p = p.parentNode) {
      if (p.nodeType !== 1) break;
      if (p.hasAttribute('hidden') || p.hasAttribute('inert')) return false;
      if (p.style && p.style.display === 'none') return false;
    }
    if (typeof n.getClientRects === 'function') {
      try { if (n.getClientRects().length === 0) return false; } catch (e) {}
    }
    return true;
  }
  function focusables(root) {
    var all = root.querySelectorAll(SEL), out = [];
    if (root.matches && root.matches(SEL) && root !== document.body && canTab(root, root)) out.push(root);
    for (var i = 0; i < all.length; i++) if (canTab(all[i], root)) out.push(all[i]);
    return out;
  }
  function resolve(root, f) {
    if (!f) return null;
    if (typeof f === 'string') { try { return root.querySelector(f) || document.querySelector(f); } catch (e) { return null; } }
    return f;
  }
  function focusIn(entry, initial) {
    var el = entry.el;
    var t = resolve(el, initial);
    if (t && t.focus) { try { t.focus(); } catch (e) {} if (document.activeElement === t) return; }
    var list = focusables(el);
    if (list.length) { try { list[0].focus(); } catch (e) {} if (document.activeElement === list[0]) return; }
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    try { el.focus(); } catch (e) {}
  }
  // Make every other body child inert, remembering only the nodes this dialog set.
  function cover(entry) {
    var kids = document.body.children;
    for (var i = 0; i < kids.length; i++) {
      var n = kids[i];
      if (n === entry.el || n.tagName === 'SCRIPT' || n.hasAttribute('inert') || kept(n)) continue;
      if (n.contains(entry.el)) continue;          // never make the dialog itself unreachable
      n.setAttribute('inert', '');
      entry.covered.push(n);
    }
  }
  // Can focus go back here? In the page, not under the hidden attribute, an inline display:none or inert, and (in a
  // browser) laid out: a button inside a closed overlay has no client rects and cannot take focus.
  function usable(r) {
    if (!r || !r.focus || r === document.body || !document.contains(r)) return false;
    for (var p = r; p && p.nodeType === 1; p = p.parentNode) {
      if (p.hasAttribute('hidden') || p.hasAttribute('inert')) return false;
      if (p.style && p.style.display === 'none') return false;
    }
    if (typeof r.getClientRects === 'function') {
      try { if (r.getClientRects().length === 0) return false; } catch (e) {}
    }
    return true;
  }

  function open(el, opts) {
    if (!el) return;
    opts = opts || {};
    var i = find(el);
    if (i >= 0) {                                  // already open: refocus only (a repaint, a second press)
      if (opts.onClose) stack[i].onClose = opts.onClose;
      if (opts.labelledBy) el.setAttribute('aria-labelledby', opts.labelledBy);
      if (stack[i].pending) stack[i].initial = opts.initialFocus;
      else if (!gateUp()) focusIn(stack[i], opts.initialFocus);
      return;
    }
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    if (opts.labelledBy) el.setAttribute('aria-labelledby', opts.labelledBy);
    var entry = { el: el, ret: document.activeElement, covered: [], onClose: opts.onClose || null };
    if (gateUp()) {                                // the sign-in form is up: wait for it (resume), touch nothing now
      entry.pending = true; entry.initial = opts.initialFocus;
      stack.push(entry);
      return;
    }
    if (el.hasAttribute('inert')) el.removeAttribute('inert');   // set by a dialog below; it is on top now
    cover(entry);
    stack.push(entry);
    focusIn(entry, opts.initialFocus);
  }

  // The sign-in form has gone: dialogs opened under it become modal now, and focus moves into the top one.
  function resume() {
    if (!stack.length || gateUp()) return;
    var t = stack[stack.length - 1], any = false;
    stack.forEach(function (o) { if (o.pending) { o.pending = false; any = true; } });
    if (!any) return;
    if (t.el.hasAttribute('inert')) t.el.removeAttribute('inert');
    cover(t);
    focusIn(t, t.initial);
    t.initial = null;
  }

  function close(el) {
    var i = find(el);
    if (i < 0) return;
    var wasTop = i === stack.length - 1;
    var entry = stack.splice(i, 1)[0];
    // a dialog above that was opened from inside this one gives focus back where this one would have
    for (var j = i; j < stack.length; j++) {
      var rj = stack[j].ret;
      if (rj && (rj === entry.el || entry.el.contains(rj))) stack[j].ret = entry.ret;
    }
    entry.covered.forEach(function (n) {
      var still = stack.some(function (o) { return o.covered.indexOf(n) >= 0; });
      if (!still) n.removeAttribute('inert');
    });
    // re-apply: every dialog still open keeps its own set, and the one on top stays modal
    stack.forEach(function (o) { o.covered.forEach(function (n) { if (n !== stack[stack.length - 1].el) n.setAttribute('inert', ''); }); });
    if (stack.length && !stack[stack.length - 1].pending) {
      var t = stack[stack.length - 1];
      if (t.el.hasAttribute('inert')) t.el.removeAttribute('inert');
      cover(t);
    }
    if (wasTop && !gateUp()) {                     // under the sign-in form, focus stays in the form
      var r = entry.ret;
      if (usable(r)) { try { r.focus(); } catch (e) {} }
      else if (stack.length) focusIn(stack[stack.length - 1], null);
    }
  }

  function top() { return stack.length ? stack[stack.length - 1].el : null; }
  function isOpen(el) { return find(el) >= 0; }

  function onKey(e) {
    if (!stack.length || gateUp()) return;
    var t = stack[stack.length - 1];
    if (t.pending) return;
    if (reportOpen()) {                            // the report card is open over the dialog: it owns both keys
      if (e.key === 'Escape' || e.key === 'Esc') e.flDialogHandled = true;   // the page's Escape stands down too
      return;
    }
    if (e.key === 'Escape' || e.key === 'Esc') {
      try { e.preventDefault(); } catch (err) {}
      e.flDialogHandled = true;
      if (typeof t.onClose === 'function') { try { t.onClose(); } catch (err) {} }
      if (find(t.el) >= 0) close(t.el);
      return;
    }
    if (e.key !== 'Tab') return;
    var list = focusables(t.el);
    var a = document.activeElement;
    if (!list.length) { try { e.preventDefault(); } catch (err) {} focusIn(t, null); return; }
    keptShowing().forEach(function (k) { list = list.concat(focusables(k)); });   // e.g. "Report an issue"
    var first = list[0], last = list[list.length - 1];
    var inside = a && (t.el.contains(a) || inKept(a));
    if (e.shiftKey) {
      if (!inside || a === first || a === t.el) { try { e.preventDefault(); } catch (err) {} last.focus(); }
    } else if (!inside || a === last) { try { e.preventDefault(); } catch (err) {} first.focus(); }
  }
  document.addEventListener('keydown', onKey, true);

  window.FLDialog = { open: open, close: close, isOpen: isOpen, top: top, resume: resume, _focusables: focusables };
})();
