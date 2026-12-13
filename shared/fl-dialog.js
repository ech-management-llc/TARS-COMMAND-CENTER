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
      if (n === entry.el || n.tagName === 'SCRIPT' || n.hasAttribute('inert')) continue;
      if (n.contains(entry.el)) continue;          // never make the dialog itself unreachable
      n.setAttribute('inert', '');
      entry.covered.push(n);
    }
  }

  function open(el, opts) {
    if (!el) return;
    opts = opts || {};
    var i = find(el);
    if (i >= 0) {                                  // already open: refocus only (a repaint, a second press)
      if (opts.onClose) stack[i].onClose = opts.onClose;
      if (opts.labelledBy) el.setAttribute('aria-labelledby', opts.labelledBy);
      focusIn(stack[i], opts.initialFocus);
      return;
    }
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    if (opts.labelledBy) el.setAttribute('aria-labelledby', opts.labelledBy);
    var entry = { el: el, ret: document.activeElement, covered: [], onClose: opts.onClose || null };
    if (el.hasAttribute('inert')) el.removeAttribute('inert');   // set by a dialog below; it is on top now
    cover(entry);
    stack.push(entry);
    focusIn(entry, opts.initialFocus);
  }

  function close(el) {
    var i = find(el);
    if (i < 0) return;
    var wasTop = i === stack.length - 1;
    var entry = stack.splice(i, 1)[0];
    entry.covered.forEach(function (n) {
      var still = stack.some(function (o) { return o.covered.indexOf(n) >= 0; });
      if (!still) n.removeAttribute('inert');
    });
    // re-apply: every dialog still open keeps its own set, and the one on top stays modal
    stack.forEach(function (o) { o.covered.forEach(function (n) { if (n !== stack[stack.length - 1].el) n.setAttribute('inert', ''); }); });
    if (stack.length) {
      var t = stack[stack.length - 1];
      if (t.el.hasAttribute('inert')) t.el.removeAttribute('inert');
      cover(t);
    }
    if (wasTop) {
      var r = entry.ret;
      if (r && r.focus && document.contains(r)) { try { r.focus(); } catch (e) {} }
      else if (stack.length) focusIn(stack[stack.length - 1], null);
    }
  }

  function top() { return stack.length ? stack[stack.length - 1].el : null; }
  function isOpen(el) { return find(el) >= 0; }

  function onKey(e) {
    if (!stack.length || gateUp()) return;
    var t = stack[stack.length - 1];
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
    var first = list[0], last = list[list.length - 1];
    var inside = a && t.el.contains(a);
    if (e.shiftKey) {
      if (!inside || a === first || a === t.el) { try { e.preventDefault(); } catch (err) {} last.focus(); }
    } else if (!inside || a === last) { try { e.preventDefault(); } catch (err) {} first.focus(); }
  }
  document.addEventListener('keydown', onKey, true);

  window.FLDialog = { open: open, close: close, isOpen: isOpen, top: top, _focusables: focusables };
})();
