/* fl-linked-docs.js — reusable "linked documents" list (patch 030 / Construction Files, W2-34).
 *
 * ONE component, dropped on any record card or document tile, that renders the documents the FL API
 * returns for that place and (optionally) lets the operator upload, open, correct and delete them.
 * "Store once, surface everywhere": the API returns exactly the docs the caller may see for that
 * target, tier-filtered server-side — this component NEVER decides visibility, it renders what the
 * server returns and is honest about signed-out / forbidden / empty / error states.
 *
 *   flLinkedDocs.mountStrip(el, { target: "property:<uuid>", canUpload: true });
 *   flLinkedDocs.mountCategory(el, { category: "construction", groupBy: "kind" });
 *
 * Options (all optional):
 *   emptyText          words for an empty list (defaults per caller: construction, sensitive, strip)
 *   filteredEmptyText  words when documents exist but none pass opts.filter
 *   forbiddenText      words for a 403 on the list
 *   unlocked           true only on the Sensitive Documents tile. Anywhere else a sensitive kind
 *                      (tax forms, EIN letters, ID pages) renders as a LOCKED reference: no file
 *                      name, no download, one button that opens the Sensitive Documents tile.
 *   onOpen(id, doc)    the caller owns the open flow (Sensitive tile: re-auth + step-up). Resolves
 *                      { ok:true, url } | { ok:false, message } | { ok:false, quiet:true }.
 *   canDelete          bool or fn(doc) -> bool: show Delete (the server still decides: 403 is shown)
 *   canEdit            bool or fn(doc) -> bool: show Edit (PATCH /api/documents/{id}, W2-33)
 *   mayEditDirect      fn(doc) -> bool: the caller's guess that the viewer sees the file directly
 *                      (not only through the record of a ?target= list); a 404 on Edit is then
 *                      worded "no longer available", not "seen through the record"
 *   editKinds          kinds offered in Edit (default: same tier as the document; a sensitive
 *                      document is never offered a non-sensitive kind — that demotion is the
 *                      owner's ruling, not a button here)
 *   entities           [{code,name}] or fn() -> that list: the company picker in Edit
 *   groupBy            'kind' or fn(doc) -> { key, label, order }
 *   kindOrder          [kind,...] order of the kind groups
 *   filter             fn(doc) -> bool, applied to what the server returned
 *   detailText         fn(doc) -> string, appended to the row's details line
 *   renderDetails      fn(doc, boxEl, ctx) -> the row gets a Details button that opens boxEl
 *   meId               the signed-in user's id (shows "uploaded by you")
 *   onLoaded(docs)     called with every document the server returned, before filtering
 *   canUpload / uploadKind / entity_code / source   the inline upload bar
 *
 * Depends on window.flApi + window.flDocuments (fl-api.js). Every value reaching the page goes
 * through textContent or esc(); no inline handlers; no markup from data.
 */
(function () {
  if (window.flLinkedDocs) return;

  // Mirrors the server's vocabularies (src/routes/documents.py CONSTRUCTION_KINDS / COST_KINDS and
  // src/services/sensitive_forms.py SENSITIVE_DOC_KINDS). Used for LABELS and RENDERING only — the
  // server applies the tiers; a kind missing here just renders with a plain label.
  var CONSTRUCTION_KINDS = ['blueprint', 'arch_drawing', 'rendering', 'permit', 'spec', 'submittal',
                            'site_photo', 'quote', 'takeoff', 'change_order'];
  var COST_KINDS = ['quote', 'takeoff', 'change_order', 'financial_report', 'deal_analysis'];
  var SENSITIVE_KINDS = ['ein_letter', 'tax_return', 'tax_form_1099', 'tax_form_w2', 'tax_form_w4',
                         'tax_form_i9', 'tax_form_k1', 'ssn_tin_doc', 'owner_pii',
                         'inbound_unclassified'];
  var KIND_LABELS = {
    general: 'Document', report: 'Report', letter: 'Letter', financial_report: 'Financial report',
    deal_analysis: 'Deal analysis', blueprint: 'Blueprint', arch_drawing: 'Architectural drawing',
    rendering: 'Rendering', permit: 'Permit', spec: 'Spec', submittal: 'Submittal',
    site_photo: 'Site photo', quote: 'Quote', takeoff: 'Takeoff', change_order: 'Change order',
    ein_letter: 'EIN letter', tax_return: 'Tax return', tax_form_1099: '1099',
    tax_form_w2: 'W-2', tax_form_w4: 'W-4', tax_form_i9: 'I-9', tax_form_k1: 'Schedule K-1',
    ssn_tin_doc: 'SSN / TIN page', owner_pii: 'Owner ID',
    inbound_unclassified: 'Unreviewed email attachment',
  };
  var EMPTY_TEXT = {
    construction: 'No construction files yet. Upload blueprints, drawings, renderings, or permits.',
    sensitive: 'No sensitive documents stored yet.',
  };
  var STRIP_EMPTY = 'No documents linked to this record yet.';
  var GENERIC_EMPTY = 'No documents yet.';

  // The real escaper: all five characters.
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function authed() { return !!(window.flApi && flApi.authed && flApi.authed()); }
  function expired() { return !!(window.flApi && flApi.authExpired && flApi.authExpired()); }
  function has(list, k) { return list.indexOf(String(k || '')) >= 0; }
  function isCost(k) { return has(COST_KINDS, k); }
  function isSensitive(k) { return has(SENSITIVE_KINDS, k); }
  function kindLabel(k) {
    var key = String(k || 'general');
    if (KIND_LABELS[key]) return KIND_LABELS[key];
    var t = key.replace(/_/g, ' ');
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  function fmtSize(n) {
    if (typeof n !== 'number' || !isFinite(n) || n < 0) return '';
    if (n < 1024) return n + ' bytes';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (Math.round(n / (1024 * 1024) * 10) / 10) + ' MB';
  }
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear();
  }
  function fmtDateTime(iso) {
    var day = fmtDate(iso);
    if (!day) return '';
    var d = new Date(iso), h = d.getHours(), m = d.getMinutes();
    var ap = h < 12 ? 'AM' : 'PM';
    h = h % 12; if (h === 0) h = 12;
    return day + ', ' + h + ':' + (m < 10 ? '0' : '') + m + ' ' + ap;
  }
  function decide(v, doc) { return typeof v === 'function' ? !!v(doc) : !!v; }

  // The plain words a server error carries: a string detail, a {message} detail, or FastAPI's
  // list of field errors ("name: field required").
  function detailText(r) {
    var d = r && r.data && r.data.detail;
    if (typeof d === 'string') return d;
    if (d && typeof d === 'object' && !Array.isArray(d) && typeof d.message === 'string') {
      return d.message;
    }
    if (Array.isArray(d)) {
      return d.map(function (e) {
        if (!e || typeof e !== 'object') return String(e);
        var loc = Array.isArray(e.loc) ? e.loc[e.loc.length - 1] : '';
        return (loc && loc !== 'body' ? loc + ': ' : '') + (e.msg || 'not accepted');
      }).join('; ');
    }
    return '';
  }

  // Only the fields that changed; a cleared optional field is sent as null (clears it server-side).
  function changedFields(doc, form) {
    var out = {};
    var name = String(form.name == null ? '' : form.name).trim();
    if (name && name !== String(doc.name || '')) out.name = name;
    var kind = String(form.kind || '');
    if (kind && kind !== String(doc.kind || '')) out.kind = kind;
    var code = String(form.entity_code == null ? '' : form.entity_code).trim();
    var was = String(doc.entity_code || '');
    if (code !== was) out.entity_code = code ? code : null;
    var notes = String(form.notes == null ? '' : form.notes).trim();
    var wasNotes = String(doc.notes || '').trim();
    if (notes !== wasNotes) out.notes = notes ? notes : null;
    return out;
  }

  // Groups in display order; inside a group the newest upload first.
  function groupDocs(docs, groupBy, kindOrder) {
    var order = kindOrder || CONSTRUCTION_KINDS.concat(SENSITIVE_KINDS);
    var fn = typeof groupBy === 'function' ? groupBy : function (d) {
      var k = String(d.kind || 'general');
      var i = order.indexOf(k);
      return { key: k, label: kindLabel(k) + (isCost(k) ? ' — cost, cleared principals only' : ''),
               order: i < 0 ? 1000 : i };
    };
    var map = {}, groups = [];
    (docs || []).forEach(function (d) {
      var g = fn(d) || { key: 'other', label: 'Other', order: 2000 };
      if (!map[g.key]) { map[g.key] = { key: g.key, label: g.label, order: g.order, docs: [] };
                         groups.push(map[g.key]); }
      map[g.key].docs.push(d);
    });
    groups.forEach(function (g) {
      g.docs.sort(function (a, b) {
        return String(b.uploaded_at || '').localeCompare(String(a.uploaded_at || ''));
      });
    });
    groups.sort(function (a, b) {
      return (a.order - b.order) || String(a.label).localeCompare(String(b.label));
    });
    return groups;
  }

  // Ask the board to open another tile (same-origin parent only).
  function flOpen(id) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'tcc:open-layer', layer: id }, window.location.origin);
        return true;
      }
    } catch (e) {}
    return false;
  }

  // A signed URL is shown as a link only when it is a real https (or local test) address.
  function safeUrl(u) {
    try {
      var p = new URL(String(u), window.location.href);
      if (p.protocol === 'https:') return p.href;
      if (p.protocol === 'http:' && (p.hostname === 'localhost' || p.hostname === '127.0.0.1')) {
        return p.href;
      }
    } catch (e) {}
    return null;
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function button(cls, text) {
    var b = el('button', cls, text);
    b.setAttribute('type', 'button');
    return b;
  }
  function inline(row) {
    var m = row.querySelector('.fl-ldoc-inline');
    if (!m) { m = el('div', 'fl-ldoc-inline fl-ldoc-msg'); m.setAttribute('role', 'status');
              row.appendChild(m); }
    return m;
  }
  function say(row, text, isErr) {
    var m = inline(row);
    m.className = 'fl-ldoc-inline ' + (isErr ? 'fl-ldoc-err' : 'fl-ldoc-msg');
    m.textContent = text;
    return m;
  }

  // Opened in a new tab; the link stays in the row in case the browser blocked the new tab.
  function showOpened(row, url) {
    var safe = safeUrl(url);
    if (!safe) { say(row, 'The file link that came back was not valid. Try again.', true); return; }
    try { window.open(safe, '_blank', 'noopener'); } catch (e) {}
    var m = say(row, 'Opened in a new tab. If nothing opened, use this link (it works for a few '
                + 'minutes): ', false);
    var a = el('a', 'fl-ldoc-link', 'Open the file');
    a.setAttribute('href', safe);
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
    m.appendChild(a);
  }

  async function openDoc(doc, btn, row, opts) {
    var prev = btn.textContent;
    btn.disabled = true; btn.textContent = 'Opening…';
    try {
      if (typeof opts.onOpen === 'function') {
        var o = await opts.onOpen(doc.id, doc);
        if (o && o.ok && o.url) { showOpened(row, o.url); }
        else if (o && o.message) { say(row, o.message, true); }
        else if (!(o && o.quiet)) { say(row, 'The file could not be opened. Try again.', true); }
      } else {
        var r = await flDocuments.downloadUrl(doc.id);
        if (r && r.ok && r.data && r.data.url) showOpened(row, r.data.url);
        else if (r && r.status === 404) say(row, 'This file is no longer available to you.', true);
        else if (r && r.status === 502) say(row, 'File storage is not answering right now. Try '
                                             + 'again shortly.', true);
        else if (r && r.status === 0) say(row, 'Could not reach Foundation Layer. Check your '
                                          + 'connection and try again.', true);
        else say(row, 'The file could not be opened (error ' + ((r && r.status) || '?') + ').',
                 true);
      }
    } catch (e) {
      say(row, 'The file could not be opened. Try again.', true);
    } finally {
      btn.disabled = false; btn.textContent = prev;
    }
  }

  // ── delete (inline confirm, never a silent remove) ──
  function openDelete(doc, row, panel, ctx) {
    panel.textContent = '';
    panel.hidden = false;
    var q = el('div', 'fl-ldoc-q', isSensitive(doc.kind) && !ctx.opts.unlocked
      ? 'Delete this locked document? This cannot be undone.'
      : 'Delete “' + String(doc.name || 'this file') + '”? It is removed everywhere it is shown. '
        + 'This cannot be undone.');
    var yes = button('fl-ldoc-btn fl-ldoc-danger', 'Delete for good');
    var no = button('fl-ldoc-btn', 'Cancel');
    no.addEventListener('click', function () { panel.hidden = true; panel.textContent = ''; });
    yes.addEventListener('click', async function () {
      yes.disabled = true; no.disabled = true; yes.textContent = 'Deleting…';
      var r;
      try { r = await flDocuments.del(doc.id); } catch (e) { r = { ok: false, status: 0 }; }
      if (r && r.ok) {
        // the row goes away with the reload, so the confirmation is a list-level note
        await ctx.reload(isSensitive(doc.kind) && !ctx.opts.unlocked ? 'Deleted.'
          : 'Deleted “' + String(doc.name || 'the file') + '”.');
        return;
      }
      yes.disabled = false; no.disabled = false; yes.textContent = 'Delete for good';
      var s = r && r.status;
      say(row, s === 403 ? 'Only the person who uploaded this file, or an admin, can delete it.'
        : s === 404 ? 'This file is no longer available to you.'
        : s === 502 ? 'File storage is not answering, so nothing was deleted. Try again shortly.'
        : s === 0 ? 'Could not reach Foundation Layer. Nothing was deleted.'
        : 'The file was not deleted (error ' + (s || '?') + ').', true);
    });
    var bar = el('div', 'fl-ldoc-bar');
    bar.appendChild(yes); bar.appendChild(no);
    panel.appendChild(q); panel.appendChild(bar);
  }

  // ── edit (PATCH /api/documents/{id}: name, kind, company, notes) ──
  function editKindsFor(doc, opts) {
    var list = opts.editKinds;
    if (typeof list === 'function') list = list(doc);
    if (!Array.isArray(list) || !list.length) {
      list = isSensitive(doc.kind) ? SENSITIVE_KINDS.slice()
        : ['general'].concat(CONSTRUCTION_KINDS);
    }
    // never offer a sensitive document a non-sensitive kind (demotion is the owner's ruling)
    if (isSensitive(doc.kind)) list = list.filter(isSensitive);
    var cur = String(doc.kind || 'general');
    if (list.indexOf(cur) < 0) list = [cur].concat(list);
    return list;
  }
  function entityList(opts) {
    var e = typeof opts.entities === 'function' ? opts.entities() : opts.entities;
    return Array.isArray(e) ? e : null;
  }
  function field(labelText, control) {
    var w = el('label', 'fl-ldoc-field');
    w.appendChild(el('span', 'fl-ldoc-flab', labelText));
    w.appendChild(control);
    return w;
  }
  function option(value, text, selected) {
    var o = el('option', null, text);
    o.setAttribute('value', value);
    if (selected) o.setAttribute('selected', '');
    return o;
  }
  function openEdit(doc, row, panel, ctx) {
    var opts = ctx.opts;
    panel.textContent = '';
    panel.hidden = false;
    var name = el('input', 'fl-ldoc-in');
    name.setAttribute('type', 'text'); name.setAttribute('maxlength', '140');
    name.value = String(doc.name || '');
    var kind = el('select', 'fl-ldoc-in');
    editKindsFor(doc, opts).forEach(function (k) {
      kind.appendChild(option(k, kindLabel(k), k === String(doc.kind || 'general')));
    });
    kind.value = String(doc.kind || 'general');
    var ents = entityList(opts);
    var ent;
    if (ents) {
      ent = el('select', 'fl-ldoc-in');
      ent.appendChild(option('', 'No company', !doc.entity_code));
      var seen = false;
      ents.forEach(function (e) {
        if (!e || !e.code) return;
        if (String(e.code) === String(doc.entity_code || '')) seen = true;
        ent.appendChild(option(String(e.code), String(e.code) + (e.name ? ' · ' + e.name : ''),
                               String(e.code) === String(doc.entity_code || '')));
      });
      if (doc.entity_code && !seen) {
        ent.appendChild(option(String(doc.entity_code), String(doc.entity_code), true));
      }
    } else {
      ent = el('input', 'fl-ldoc-in');
      ent.setAttribute('type', 'text'); ent.setAttribute('autocomplete', 'off');
    }
    ent.value = String(doc.entity_code || '');
    var notes = el('textarea', 'fl-ldoc-in');
    notes.setAttribute('rows', '2');
    notes.value = String(doc.notes || '');
    var save = button('fl-ldoc-btn fl-ldoc-primary', 'Save changes');
    var cancel = button('fl-ldoc-btn', 'Cancel');
    cancel.addEventListener('click', function () { panel.hidden = true; panel.textContent = ''; });
    save.addEventListener('click', async function () {
      if (!String(name.value || '').trim()) { say(row, 'The file needs a name.', true); return; }
      var changes = changedFields(doc, { name: name.value, kind: kind.value,
                                         entity_code: ent.value, notes: notes.value });
      if (!Object.keys(changes).length) { say(row, 'Nothing changed.', false); return; }
      save.disabled = true; cancel.disabled = true; save.textContent = 'Saving…';
      var r;
      try {
        r = await flApi.callX('PATCH', '/api/documents/' + encodeURIComponent(doc.id), changes);
      } catch (e) { r = { ok: false, status: 0 }; }
      if (r && r.ok) {
        // The server may have done more than asked (a rename that looks like a tax form re-files
        // the document as protected; links other people can see are swept): its plain notice is
        // shown in a list-level note that outlives the reload, since the row may leave the list.
        var notice = r.data && typeof r.data.notice === 'string' ? r.data.notice.trim() : '';
        await ctx.reload(notice ? 'Saved. ' + notice : 'Saved.');
        return;
      }
      save.disabled = false; cancel.disabled = false; save.textContent = 'Save changes';
      var s = r && r.status, d = detailText(r);
      // a list narrowed to a record (?target=) also shows files seen only through that record;
      // the server answers 404 to a change from such a viewer while the file is still listed (CT3).
      // When the caller's own guess says this viewer sees the file directly, a 404 means it is gone
      // (deleted since the list loaded): say so and reload the list (RB1).
      var direct = s === 404 && ctx.opts.target && typeof opts.mayEditDirect === 'function'
        && decide(opts.mayEditDirect, doc);
      if (direct) {
        await ctx.reload('This file is no longer available to you.');
        return;
      }
      say(row, (s === 405 || s === 501)
          ? 'Correcting a file is not available yet: the server update for it has not been '
            + 'deployed. Nothing was changed.'
        : (s === 404 && ctx.opts.target)
          ? 'You can see this file through the record it is attached to, but only the person '
            + 'who uploaded it or people given its company can change it. Nothing was changed.'
        : s === 404 ? 'This file is no longer available to you.'
        : s === 403 ? (d || 'You can see this file but cannot change it.')
        : s === 422 ? 'Not saved: ' + (d || 'one of the values was not accepted.')
        : s === 409 ? 'Not saved: ' + (d || 'it conflicts with another change.')
        : s === 503 ? (d || 'This needs a database update that has not been applied yet.')
        : s === 0 ? 'Could not reach Foundation Layer. Nothing was changed.'
        : 'Not saved (error ' + (s || '?') + ').', true);
    });
    var grid = el('div', 'fl-ldoc-form');
    grid.appendChild(field('Name', name));
    grid.appendChild(field('Type', kind));
    grid.appendChild(field('Company', ent));
    grid.appendChild(field('Notes', notes));
    var bar = el('div', 'fl-ldoc-bar');
    bar.appendChild(save); bar.appendChild(cancel);
    panel.appendChild(grid); panel.appendChild(bar);
  }

  function metaLine(doc, opts, locked) {
    var parts = [];
    var day = fmtDate(doc.uploaded_at);
    if (day) parts.push('Uploaded ' + day);
    if (!locked) {
      var sz = fmtSize(doc.size_bytes);
      if (sz) parts.push(sz);
      if (doc.entity_code) parts.push('Company ' + doc.entity_code);
      if (opts.meId && doc.created_by && String(doc.created_by) === String(opts.meId)) {
        parts.push('by you');
      }
    }
    if (typeof opts.detailText === 'function') {
      var x = '';
      try { x = opts.detailText(doc) || ''; } catch (e) { x = ''; }
      if (x) parts.push(x);
    }
    return parts.join(' · ');
  }

  function row(doc, opts, ctx) {
    var locked = isSensitive(doc.kind) && !opts.unlocked;
    var wrap = el('div', 'fl-ldoc-row' + (locked ? ' fl-ldoc-locked' : ''));
    wrap.setAttribute('data-doc-id', String(doc.id));
    var main = el('div', 'fl-ldoc-main');
    var kindCls = 'fl-ldoc-kind' + (isCost(doc.kind) ? ' fl-ldoc-cost' : '')
      + (isSensitive(doc.kind) ? ' fl-ldoc-sens' : '');
    main.appendChild(el('span', kindCls, (isSensitive(doc.kind) ? '🔒 ' : '') + kindLabel(doc.kind)));
    // locked: the file NAME is never shown (a name like "1099_<person>_2025.pdf" is itself personal)
    main.appendChild(el('span', 'fl-ldoc-name',
                        locked ? 'Locked sensitive document' : String(doc.name || 'Untitled')));
    var acts = el('span', 'fl-ldoc-acts');
    var panel = el('div', 'fl-ldoc-panel');
    panel.hidden = true;
    if (locked) {
      var go = button('fl-ldoc-btn fl-ldoc-dl', 'Open in Sensitive Documents');
      go.addEventListener('click', function () {
        if (!flOpen('sensitive-documents')) {
          say(wrap, 'Open the Sensitive Documents tile from the board to see this file.', false);
        }
      });
      acts.appendChild(go);
    } else {
      var dl = button('fl-ldoc-btn fl-ldoc-dl',
                      typeof opts.onOpen === 'function' ? 'Open' : 'Download');
      dl.addEventListener('click', function () { openDoc(doc, dl, wrap, opts); });
      acts.appendChild(dl);
      if (typeof opts.renderDetails === 'function') {
        var det = button('fl-ldoc-btn fl-ldoc-det', 'Details');
        det.setAttribute('aria-expanded', 'false');
        det.addEventListener('click', function () {
          var open = panel.hidden || panel.getAttribute('data-mode') !== 'details';
          if (!open) { panel.hidden = true; panel.textContent = '';
                       det.setAttribute('aria-expanded', 'false'); return; }
          panel.textContent = ''; panel.hidden = false; panel.setAttribute('data-mode', 'details');
          det.setAttribute('aria-expanded', 'true');
          try { opts.renderDetails(doc, panel, ctx); }
          catch (e) { panel.textContent = 'Details could not be shown.'; }
        });
        acts.appendChild(det);
      }
      if (decide(opts.canEdit, doc)) {
        var ed = button('fl-ldoc-btn fl-ldoc-edit', 'Edit');
        ed.addEventListener('click', function () {
          panel.setAttribute('data-mode', 'edit'); openEdit(doc, wrap, panel, ctx);
        });
        acts.appendChild(ed);
      }
      if (decide(opts.canDelete, doc)) {
        var del = button('fl-ldoc-btn fl-ldoc-del', 'Delete');
        del.addEventListener('click', function () {
          panel.setAttribute('data-mode', 'delete'); openDelete(doc, wrap, panel, ctx);
        });
        acts.appendChild(del);
      }
    }
    main.appendChild(acts);
    wrap.appendChild(main);
    var meta = metaLine(doc, opts, locked);
    if (meta) wrap.appendChild(el('div', 'fl-ldoc-meta', meta));
    wrap.appendChild(panel);
    return wrap;
  }

  function styleOnce() {
    if (document.getElementById('fl-ldoc-style')) return;
    var s = document.createElement('style');
    s.id = 'fl-ldoc-style';
    s.textContent =
      '.fl-ldoc{font:14px system-ui,sans-serif;margin:8px 0}'
      + '.fl-ldoc-group{font-size:12px;font-weight:700;letter-spacing:.03em;opacity:.8;'
      + 'margin:14px 0 4px;text-transform:uppercase}'
      + '.fl-ldoc-row{padding:6px 0;border-bottom:1px solid rgba(128,128,128,.15)}'
      + '.fl-ldoc-main{display:flex;align-items:center;gap:8px;flex-wrap:wrap}'
      + '.fl-ldoc-kind{font-size:11px;text-transform:uppercase;letter-spacing:.03em;opacity:.75;'
      + 'min-width:96px}'
      + '.fl-ldoc-cost{color:#b26a00;font-weight:600;opacity:1}'
      + '.fl-ldoc-sens{color:var(--yellow,#b45309);font-weight:600;opacity:1}'
      + '.fl-ldoc-name{flex:1;min-width:120px;overflow:hidden;text-overflow:ellipsis;'
      + 'white-space:nowrap}'
      + '.fl-ldoc-locked .fl-ldoc-name{font-style:italic;opacity:.8}'
      + '.fl-ldoc-acts{display:flex;gap:6px;flex-wrap:wrap}'
      + '.fl-ldoc-btn{font-size:13px;cursor:pointer;min-height:32px;padding:4px 10px;'
      + 'border-radius:6px;border:1px solid rgba(128,128,128,.4);background:transparent;'
      + 'color:inherit;font-family:inherit}'
      + '.fl-ldoc-btn:disabled{opacity:.6;cursor:default}'
      + '.fl-ldoc-primary{background:#4f46e5;color:#fff;border-color:#4f46e5}'
      + '.fl-ldoc-danger{background:#b91c1c;color:#fff;border-color:#b91c1c}'
      + '.fl-ldoc-meta{font-size:12px;opacity:.7;margin-top:2px}'
      + '.fl-ldoc-panel{margin:8px 0 4px;padding:10px;border:1px solid rgba(128,128,128,.25);'
      + 'border-radius:8px}'
      + '.fl-ldoc-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));'
      + 'gap:8px}'
      + '.fl-ldoc-field{display:flex;flex-direction:column;font-size:12px;gap:3px}'
      + '.fl-ldoc-in{font:inherit;font-size:14px;padding:6px 8px;border-radius:6px;'
      + 'border:1px solid #cbd5e0;background:#fff;color:#0f172a}'
      + '.fl-ldoc-bar{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}'
      + '.fl-ldoc-q{margin-bottom:4px}'
      + '.fl-ldoc-link{color:#6366f1;text-decoration:underline}'
      + '.fl-ldoc-empty,.fl-ldoc-msg{opacity:.75;padding:6px 0}'
      + '.fl-ldoc-err{color:var(--red,#dc2626);padding:6px 0}'
      + '.fl-ldoc-note{padding:6px 10px;margin:4px 0;border-radius:6px;'
      + 'background:rgba(79,70,229,.08)}';
    document.head.appendChild(s);
  }

  function message(el2, cls, text) {
    el2.textContent = '';
    el2.appendChild(el('div', cls, text));
  }

  function render(host, state, opts, ctx) {
    styleOnce();
    host.classList.add('fl-ldoc');
    host.textContent = '';
    if (!authed()) {
      message(host, 'fl-ldoc-msg', expired()
        ? 'Your session expired. Sign in again to see documents.'
        : 'Sign in to see documents.');
      return;
    }
    // a note from the last action (Saved / Deleted / the server's notice) stays on top until the
    // next plain reload; re-renders (filters, sign-in details) keep it
    if (ctx && ctx.note) {
      var n = el('div', 'fl-ldoc-note', ctx.note);
      n.setAttribute('role', 'status');
      host.appendChild(n);
    }
    if (state.loading) { host.appendChild(el('div', 'fl-ldoc-msg', 'Loading…')); return; }
    if (state.forbidden) {
      host.appendChild(el('div', 'fl-ldoc-msg',
                          opts.forbiddenText || "You don't have access to these documents."));
      return;
    }
    if (state.error) {
      host.appendChild(el('div', 'fl-ldoc-err', state.status === 0
        ? 'Could not reach Foundation Layer. Check your connection and reload.'
        : 'Documents could not be loaded just now. Reload to try again.'));
      return;
    }
    var all = state.docs || [];
    var docs = typeof opts.filter === 'function' ? all.filter(function (d) {
      try { return !!opts.filter(d); } catch (e) { return true; }
    }) : all;
    if (!docs.length) {
      host.appendChild(el('div', 'fl-ldoc-empty', all.length
        ? (opts.filteredEmptyText || 'No files match these filters.')
        : (opts.emptyText || GENERIC_EMPTY)));
    } else if (opts.groupBy) {
      groupDocs(docs, opts.groupBy, opts.kindOrder).forEach(function (g) {
        host.appendChild(el('div', 'fl-ldoc-group', g.label + ' (' + g.docs.length + ')'));
        g.docs.forEach(function (d) { host.appendChild(row(d, opts, ctx)); });
      });
    } else {
      docs.forEach(function (d) { host.appendChild(row(d, opts, ctx)); });
    }
    if (opts.canUpload) host.appendChild(uploadControl(host, opts, ctx));
  }

  function uploadControl(host, opts, ctx) {
    var bar = el('div', 'fl-ldoc-upload');
    bar.style.marginTop = '8px';
    var input = document.createElement('input');
    input.setAttribute('type', 'file');
    var msg = el('span', 'fl-ldoc-msg');
    msg.style.marginLeft = '8px';
    input.addEventListener('change', async function () {
      var f = input.files && input.files[0];
      if (!f) return;
      input.disabled = true; msg.textContent = 'Uploading…';
      try {
        var meta = { kind: opts.uploadKind || 'general', notes: 'via ' + (opts.source || 'strip') };
        if (opts.entity_code) meta.entity_code = opts.entity_code;
        var up = await flDocuments.upload(f, meta);
        if (!up || !up.ok || !up.data || !up.data.id) {
          msg.textContent = up && up.status === 403
            ? 'That document type needs financial clearance.'
            : 'Upload failed (error ' + ((up && up.status) || '?') + ').';
          input.disabled = false; return;
        }
        // a strip that is a link target links the fresh upload to its record
        if (opts.target) {
          var t = String(opts.target).split(':');
          var lk = await flDocuments.link(up.data.id, t[0], t.slice(1).join(':'));
          if (!lk || !lk.ok) {
            msg.textContent = 'Saved, but it could not be attached to this record (error '
              + ((lk && lk.status) || '?') + ').';
            input.disabled = false; return;
          }
        }
        await ctx.reload('Saved.');   // the upload bar is redrawn, so the note is list-level
      } catch (e) {
        msg.textContent = 'Upload failed.';
        input.disabled = false;
      }
    });
    bar.appendChild(input); bar.appendChild(msg);
    return bar;
  }

  function mount(host, opts) {
    var ctx = { opts: opts, docs: null, seq: 0, note: '' };
    ctx.rerender = function () {
      if (ctx.last) render(host, ctx.last, ctx.opts, ctx);
    };
    // note: the words to keep above the list after this reload ('' clears the last one)
    ctx.reload = async function (note) {
      var my = ++ctx.seq;
      ctx.note = typeof note === 'string' ? note : '';
      ctx.last = { loading: true };
      render(host, ctx.last, ctx.opts, ctx);
      var o = ctx.opts, state;
      try {
        var filters = {};
        if (o.target) filters.target = o.target;
        if (o.category) filters.category = o.category;
        if (o.entity_code && !o.target) filters.entity_code = o.entity_code;
        var r = authed() ? await flDocuments.list(filters) : { ok: false, status: 0 };
        if (r && r.ok && Array.isArray(r.data)) state = { docs: r.data };
        else if (r && r.status === 404 && o.target) state = { docs: [] };   // target not visible
        else if (r && r.status === 403) state = { forbidden: true };
        else state = { error: true, status: r ? r.status : 0 };
      } catch (e) {
        state = { error: true, status: 0 };
      }
      if (my !== ctx.seq) return;   // a newer load replaced this one
      ctx.last = state;
      ctx.docs = state.docs || null;
      render(host, state, ctx.opts, ctx);
      if (state.docs && typeof o.onLoaded === 'function') {
        try { o.onLoaded(state.docs); } catch (e) {}
      }
    };
    ctx.reload();
    return {
      reload: function () { return ctx.reload(); },
      rerender: function () { ctx.rerender(); },
      update: function (patch) { ctx.opts = Object.assign({}, ctx.opts, patch || {});
                                 return ctx.reload(); },
      set: function (patch) { ctx.opts = Object.assign({}, ctx.opts, patch || {}); ctx.rerender(); },
      docs: function () { return ctx.docs ? ctx.docs.slice() : null; },
    };
  }

  window.flLinkedDocs = {
    // strip for a record card: shows docs linked to opts.target ("<type>:<id>")
    mountStrip: function (host, opts) {
      opts = Object.assign({ emptyText: STRIP_EMPTY }, opts || {});
      return mount(host, opts);
    },
    // a category view (Construction Files, Sensitive Documents): every doc of that set the caller
    // can see. The empty wording follows the category unless the caller passes its own.
    mountCategory: function (host, opts) {
      opts = Object.assign({ category: 'construction' }, opts || {});
      if (!opts.emptyText) opts.emptyText = EMPTY_TEXT[opts.category] || GENERIC_EMPTY;
      return mount(host, opts);
    },
    KIND_LABELS: KIND_LABELS,
    CONSTRUCTION_KINDS: CONSTRUCTION_KINDS.slice(),
    COST_KINDS: COST_KINDS.slice(),
    SENSITIVE_KINDS: SENSITIVE_KINDS.slice(),
    kindLabel: kindLabel, isCost: isCost, isSensitive: isSensitive,
    esc: esc, fmtSize: fmtSize, fmtDate: fmtDate, fmtDateTime: fmtDateTime,
    detailText: detailText, changedFields: changedFields, groupDocs: groupDocs,
    safeUrl: safeUrl, flOpen: flOpen,
  };
})();
