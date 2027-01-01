/* ════════════════════════════════════════════════════════════════
   fl-records-tile.js — shared renderer for the source-of-truth Admin
   record tiles (spine §2b): Personal Information, Accounts, Loans &
   Lenders, Vendors & Professionals.

   One FLRecordsTile.mount(cfg) builds an add-form + a list of existing
   records for a given `kind`, persisting to /api/admin-records (RLS-scoped)
   via window.flRecords. These are SOURCE-OF-TRUTH records, so — exactly
   like portfolio-facts — they're server-only: no localStorage fallback. If
   you're not signed in we show a sign-in card, never a fake local store.

   NULL-vs-0 honesty (the load-bearing rule): a blank field is OMITTED from
   `details` (absent key = "not provided" → UNKNOWN). A typed 0 is kept as a
   real zero (e.g. a paid-off loan balance = 0). Nothing is guessed.

   cfg = {
     kind, title, icon, blurb,
     labelLabel,                       // label for the record's primary name field
     entityLink: bool,                 // show an entity dropdown -> entity_code
     propertyLink: bool,               // show a property dropdown -> property_id (W2-35: loans)
     retentionDefault: '7yr'|'permanent'|'3yr'|null,
     fields: [ {key,label,type,ph,options?,suffix?,digits?,why?,yes?} ]   // type: text|number|date|select|textarea|yes
   }

   type 'yes' (W5-06b): a recorded agreement saved as the JSON boolean true, never the string "true" or "Yes".
   The box offers "— not recorded —" and one choice worded by `yes`. Picking it saves true; emptying it removes the
   key (not recorded). A stored value that is not exactly true (an older or AI-filed "Yes") does NOT count as
   agreement: the edit form opens empty with a sentence, keeps the value unless the choice is picked, and removes it
   only by its own "Remove it from this record" tick.

   Edit (W2-35): every card has an Edit button that opens the same field grid, prefilled, in place of
   the card (one card at a time). Only what changed is sent to PATCH /api/admin-records/{id}; a box
   that held a value and is emptied is sent as null, which removes that one field (the server merges
   `details` shallowly, TD-251). The digit guards run on the edit form exactly as on the add form. A
   422 is shown next to the box it is about; 403 / 404 / a lost session each get their own words, and
   nothing on the card changes unless the server answered with the saved record.

   Fields the tile's form does not know (an AI-filed record's keys, an older form's keys) are shown on
   the card under "Also on file", never hidden, and the edit form can remove them. A key that holds
   the last digits of an account is shown as its last four only.

   Documents (W2-35): each card carries the shared linked-documents strip (shared/fl-linked-docs.js)
   for target admin_record:<id> when that file is on the page; the strip draws only what the server
   returns for this record.

   digits (TD-216): a text field may declare a digits constraint — `digits: 4` (exactly four) or
   `digits: {min, max}` — the vocabulary FL's declared field schema uses (patch 041). The renderer
   enforces it IN THE BROWSER, before the request leaves: inputmode="numeric", pattern (no maxlength:
   it cuts an uncancellable insertion to the wrong digits silently — see fieldInputHtml), and handlers
   for typing, paste and drop that refuse anything else with a sentence under the box
   (`why` is the product-voice reason, e.g. "the full account number does not belong here"). A
   short entry is hinted live ("2 of 4 digits") and blocks the save; blank is legitimate (UNKNOWN).
   FL enforces the same rule server-side (measured 2026-10-24: 12 digits -> 422), so this is the
   half that explains, never the only guard.
   ════════════════════════════════════════════════════════════════ */
(function () {
  if (window.FLRecordsTile) return;

  // The real escaper: all five characters (& < > " '), so a value is safe in text and in an attribute
  // whichever quote the attribute uses (TD-239).
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Plain words for a stored code ('7yr' -> 'Keep 7 years', 'bank_account' -> 'Bank account'), from the one
  // shared map in shared/fl-labels.js (W2-23). A code the map does not know comes back humanized, never hidden.
  // If the map is not on the page, `raw` is shown instead: the stored value as it is, never a blank. The
  // result is plain text, so every caller still passes it through esc() before it reaches the page.
  function plainWords(group, value, raw) {
    var L = window.FLLabels;
    if (L && typeof L.label === 'function') {
      var w = L.label(group, value);
      if (w) return w;
    }
    return raw;
  }

  var CSS =
    '.rec-blurb b{color:var(--txt,#0f172a)}' +
    '.rec-form{margin:12px 0}' +
    '.rec-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px 14px;margin-top:10px}' +
    '.rec-field{display:flex;flex-direction:column}.rec-field.full{grid-column:1/-1}' +
    '.rec-lab{font-size:11.5px;font-weight:600;color:var(--dim,#8a8a93);margin-bottom:4px}' +
    '.rec-in{width:100%;background:#fff;border:1.5px solid #cbd5e0;border-radius:6px;padding:8px 10px;font-size:13px;font-family:inherit;color:#0f172a}' +
    '.rec-in:focus{outline:none;border-color:#6366f1}' +
    '.rec-hint{font-size:10.5px;color:var(--mut,#94a3b8);margin-top:3px}' +
    '.rec-fieldmsg{font-size:11px;margin-top:3px;line-height:1.35}.rec-fieldmsg.err{color:var(--red,#dc2626);font-weight:700}.rec-fieldmsg.mut{color:var(--mut,#94a3b8)}' +
    '.rec-in[aria-invalid="true"]{border-color:#dc2626}' +
    '.rec-save{margin-top:12px;background:#4f46e5;color:#fff;border:none;border-radius:6px;padding:9px 18px;font-size:13px;font-weight:800;cursor:pointer;font-family:inherit}' +
    '.rec-save:hover{filter:brightness(1.06)}.rec-save:disabled{opacity:.6;cursor:default}' +
    '.rec-msg{font-size:12px;margin-top:8px;min-height:16px}' +
    '.rec-card{margin-bottom:10px}' +
    '.rec-top{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}' +
    '.rec-label{font-size:15px;font-weight:800;color:var(--txt,#0f172a)}' +
    '.rec-ent{font-size:10.5px;font-weight:800;letter-spacing:.4px;color:#475569;background:#eef2ff;padding:1px 7px;border-radius:10px}' +
    '.rec-ret{font-size:10.5px;font-weight:700;color:#92400e;background:#fef3c7;padding:1px 7px;border-radius:10px}' +
    '.rec-details{display:grid;grid-template-columns:1fr 1fr;gap:4px 14px;margin-top:8px}' +
    '.rec-dl{display:flex;justify-content:space-between;gap:8px;font-size:12.5px;border-bottom:1px dotted var(--line,#e2e8f0);padding:2px 0}' +
    '.rec-dl span{color:var(--mut,#64748b)}.rec-dl b{color:var(--txt,#0f172a)}' +
    '.rec-notes{margin-top:8px;font-size:12px;color:var(--mut,#475569);font-style:italic}' +
    '.rec-docs{margin-top:8px;font-size:11.5px;color:var(--mut,#64748b)}' +
    '.rec-acts{margin-left:auto;display:flex;gap:6px}' +
    '.rec-prop{font-size:10.5px;font-weight:700;color:#065f46;background:#d1fae5;padding:1px 7px;border-radius:10px}' +
    '.rec-edit-btn,.rec-ecancel,.rec-docs-show{background:#eef2ff;border:1.5px solid #c7d2fe;color:#3730a3;border-radius:6px;padding:4px 12px;font-size:12px;font-weight:800;cursor:pointer;font-family:inherit;line-height:1.4}' +
    '.rec-edit-btn:hover,.rec-ecancel:hover,.rec-docs-show:hover{background:#e0e7ff}' +
    '.rec-extra-head{margin-top:8px;font-size:10.5px;font-weight:800;letter-spacing:.4px;color:var(--dim,#8a8a93)}' +
    '.rec-xrow{display:flex;align-items:center;gap:10px;font-size:12.5px;padding:3px 0;border-bottom:1px dotted var(--line,#e2e8f0);flex-wrap:wrap}' +
    '.rec-xrow span{color:var(--mut,#64748b)}.rec-xrow label{margin-left:auto;font-size:12px}' +
    '.rec-ebar{display:flex;gap:8px;align-items:center;margin-top:12px}.rec-ebar .rec-save{margin-top:0}' +
    '.rec-saved{font-size:12px;margin-top:6px}' +
    '.rec-del{background:#fef2f2;border:1.5px solid #fca5a5;color:#b91c1c;border-radius:6px;padding:4px 12px;font-size:12px;font-weight:800;cursor:pointer;font-family:inherit;line-height:1.4}' +
    '.rec-del:hover{background:#fee2e2;border-color:#f87171}' +
    '.ok{color:var(--green,#16a34a);font-weight:700}.err{color:var(--red,#dc2626);font-weight:700}';

  // ── TD-216: declared digit constraints ─────────────────────────────────────────────────────
  function digitSpec(f) {
    if (f.digits == null) return null;
    var d = f.digits, min = typeof d === 'number' ? d : (d.min || 0), max = typeof d === 'number' ? d : (d.max || min);
    return { min: min, max: max, exact: min === max };
  }
  function digitCheck(v, spec) {
    var s = String(v == null ? '' : v), digits = s.replace(/[^0-9]/g, '');
    return { digits: digits, n: digits.length, nonDigits: digits.length !== s.length, over: digits.length > spec.max, short: digits.length > 0 && digits.length < spec.min };
  }
  // the sentence under the box: what the box is for, why the rest does not belong here, and what was (not) kept
  function digitWhy(f, spec, kind, n) {
    var lab = '<b>' + esc(f.label) + '</b>', why = f.why ? ' — ' + esc(f.why) : '';
    var count = spec.exact ? 'exactly ' + spec.max + ' digit' + (spec.max === 1 ? '' : 's') : spec.min + ' to ' + spec.max + ' digits';
    if (kind === 'over') return lab + ' takes ' + count + why + '. The box is full; the extra digit was not kept.';
    if (kind === 'paste') return 'That has ' + n + ' digits. ' + lab + ' takes ' + count + why + '. None of it was kept — type just the ' + (spec.exact ? 'last ' + spec.max : 'digits that belong here') + '.';
    if (kind === 'letters') return lab + ' is digits only' + why + '. What you entered was not kept.';
    if (kind === 'short') return lab + ' needs ' + count + ' — ' + n + ' entered. Nothing was saved.';
    return '';
  }
  // The two forms the guards and field messages work in: the add form, and the one edit form open on a card (W2-35).
  // f.key comes from the page's own config, never from data.
  var ADD = { sel: '#rec-form', fm: 'rec-fm-' };
  var EDIT = { sel: '#rec-edit', fm: 'rec-efm-' };
  function boxFor(f, form) { return document.querySelector((form || ADD).sel + ' [data-k="' + f.key + '"]'); }
  function fieldMsg(f, html, cls, form) {
    form = form || ADD;
    var fm = document.getElementById(form.fm + f.key), el = boxFor(f, form);
    if (fm) { fm.className = 'rec-fieldmsg' + (html ? ' ' + cls : ''); fm.innerHTML = html || ''; }
    if (el) { if (cls === 'err' && html) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid'); }
  }
  // typing, paste, drop and autofill all end in one of three states: accepted (digits within the limit), short (hinted,
  // the save blocks), or refused (the box keeps its last accepted value and says why). The cancellable paths are refused
  // before anything lands; whatever the browser inserts anyway is caught by the `input` backstop and put back.
  function wireDigitGuards(cfg, form) {
    form = form || ADD;
    cfg.fields.forEach(function (f) {
      var spec = digitSpec(f); if (!spec) return;
      var el = boxFor(f, form); if (!el) return;
      el.dataset.ok = digitCheck(el.value, spec).nonDigits || digitCheck(el.value, spec).over ? '' : el.value;   // a prefilled edit box starts accepted
      var settle = function (v) {                      // v is already clean digits within the limit
        el.value = v; el.dataset.ok = v;
        var c = digitCheck(v, spec);
        if (c.short) fieldMsg(f, c.n + ' of ' + spec.min + ' digits', 'mut', form); else fieldMsg(f, '', '', form);
      };
      // a pasted or dropped chunk arrives with what the clipboard added — Excel's line end, a selected word's trailing space:
      // the browser strips line ends from a single-line box and the save trims, so the check does the same (round 1)
      var normChunk = function (text) { return String(text == null ? '' : text).replace(/[\r\n]/g, '').replace(/^\s+|\s+$/g, ''); };
      var tryInsert = function (text, kind, ev) {       // what the box WOULD hold if `text` replaced the selection
        if (kind !== 'type') { text = normChunk(text); if (text === '') return; }   // an image, a file, an empty clipboard: the browser's own default inserts nothing — never replace a selection with nothing (round 1)
        var a = el.selectionStart == null ? el.value.length : el.selectionStart, b = el.selectionEnd == null ? a : el.selectionEnd;
        var would = el.value.slice(0, a) + text + el.value.slice(b), c = digitCheck(would, spec);
        if (c.nonDigits) { ev.preventDefault(); fieldMsg(f, digitWhy(f, spec, 'letters', c.n), 'err', form); return; }
        // one keystroke too many is "the box is full"; a longer chunk arriving at once (paste, drop, an autocorrect or
        // automation insert) is told by its size, because none of it was kept
        if (c.over) { ev.preventDefault(); fieldMsg(f, digitWhy(f, spec, (kind === 'type' && text.length === 1) ? 'over' : 'paste', digitCheck(text, spec).n), 'err', form); return; }
        if (kind !== 'type') { ev.preventDefault(); settle(would); try { el.setSelectionRange(a + text.length, a + text.length); } catch (e) {} }
      };
      el.addEventListener('beforeinput', function (ev) {
        var t = ev.inputType || '';
        if (t.indexOf('insert') !== 0 || t === 'insertFromPaste' || t === 'insertFromDrop' || ev.data == null) return;   // paste/drop have their own handlers
        tryInsert(String(ev.data), 'type', ev);
      });
      el.addEventListener('paste', function (ev) {
        var cd = ev.clipboardData || window.clipboardData, text = cd ? String(cd.getData('text') || '') : '';
        if (!cd) return;                                 // no clipboard access: the input backstop below decides
        tryInsert(text, 'paste', ev);
      });
      el.addEventListener('drop', function (ev) {
        // the drop point is the browser's, not this box's old caret: refuse here only what can never fit; what fits lands where
        // it was dropped and the input backstop settles it, or puts the box back with a sentence (round 1)
        var dt = ev.dataTransfer; if (!dt) return;
        var text = normChunk(dt.getData('text') || ''); if (text === '') return;
        var t = digitCheck(text, spec);
        if (t.nonDigits) { ev.preventDefault(); fieldMsg(f, digitWhy(f, spec, 'letters', t.n), 'err', form); return; }
        if (t.n > spec.max) { ev.preventDefault(); fieldMsg(f, digitWhy(f, spec, 'paste', t.n), 'err', form); return; }
      });
      el.addEventListener('input', function () {        // backstop: autofill, IME, a drop, an uncancellable insertion, or a browser that skipped the handlers above
        var v = normChunk(el.value), c = digitCheck(v, spec);   // padding an insertion carried is not a refusal
        if (c.nonDigits || c.over) {
          var prev = el.dataset.ok || '', extra = c.n - digitCheck(prev, spec).n;   // the box goes back to its last accepted value
          el.value = prev;
          // the count the sentence gives is what the insertion carried (extra), not the box's would-be total (the owner's ruling, 2026-10-28)
          fieldMsg(f, digitWhy(f, spec, c.nonDigits ? 'letters' : (extra === 1 ? 'over' : 'paste'), c.nonDigits ? c.n : extra), 'err', form);
          return;
        }
        settle(v);
      });
    });
  }

  // val (W2-35): the value an edit form opens with ('' on the add form). A select whose stored value is not one of
  // the page's choices keeps it as an extra choice marked "(on file)", so opening the form never changes it silently.
  function fieldInputHtml(f, form, val) {
    form = form || ADD;
    val = val == null ? '' : String(val);
    var attrs = 'class="rec-in" data-k="' + esc(f.key) + '"';
    var spec = digitSpec(f);
    if (spec) {                                          // TD-216: the native backstop + the right keyboard; the handlers say why
      // no maxlength, on purpose (measured 2026-10-24): an insertion the browser will not let a handler cancel — the
      // editing command extensions, text expanders and some password managers use — is cut by maxlength to its FIRST
      // four digits, silently; the wrong four of a full number would then save as the "last 4". Without it the `input`
      // backstop sees the whole value and refuses it with a sentence.
      attrs += ' inputmode="numeric" pattern="[0-9]{' + (spec.exact ? spec.max : spec.min + ',' + spec.max) + '}" autocomplete="off" aria-describedby="' + esc(form.fm + f.key) + '"';
    } else if (form === EDIT) {
      attrs += ' aria-describedby="' + esc(form.fm + f.key) + '"';
    }
    if (f.type === 'select') {
      var opts = f.options || [];
      var extra = (val !== '' && opts.indexOf(val) < 0) ? '<option value="' + esc(val) + '" selected>' + esc(val) + ' (on file)</option>' : '';
      return '<select ' + attrs + '><option value="">—</option>' +
        opts.map(function (o) { return '<option value="' + esc(o) + '"' + (o === val ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join('') +
        extra + '</select>';
    }
    if (f.type === 'yes') {
      return '<select ' + attrs + '><option value="">— not recorded —</option>' +
        '<option value="yes"' + (val === 'yes' ? ' selected' : '') + '>' + esc(f.yes || 'Yes') + '</option></select>';
    }
    if (f.type === 'textarea') {
      return '<textarea ' + attrs + ' rows="2" placeholder="' + esc(f.ph || '') + '">' + esc(val) + '</textarea>';
    }
    var typeAttr = spec ? '' : (f.type === 'number' ? ' inputmode="decimal"' : (f.type === 'date' ? ' type="date"' : ''));
    var ph = f.ph != null ? f.ph : (f.type === 'number' ? 'blank = unknown' : '');
    return '<input ' + attrs + typeAttr + ' placeholder="' + esc(ph) + '"' + (val !== '' ? ' value="' + esc(val) + '"' : '') + '>';
  }

  // the field boxes of a form; on the edit form every box has a line under it for the server's answer about it
  function fieldsHtml(cfg, form, vals, notes, hidden) {
    vals = vals || {}; notes = notes || {}; hidden = hidden || {};
    return cfg.fields.map(function (f) {
      var note = notes[f.key] || '';
      var withMsg = digitSpec(f) || form === EDIT;
      return '<div class="rec-field' + (f.full ? ' full' : '') + '"><span class="rec-lab">' + esc(f.label) + '</span>' +
        fieldInputHtml(f, form, vals[f.key]) + (f.hint ? '<span class="rec-hint">' + esc(f.hint) + '</span>' : '') +
        (withMsg ? '<span class="rec-fieldmsg' + (note ? ' err' : '') + '" id="' + esc(form.fm + f.key) + '" aria-live="polite">' + note + '</span>' : '') +
        (hidden[f.key] ? '<label class="rec-hint"><input type="checkbox" class="rec-xdel" data-x="' + esc(f.key) + '"> Remove it from this record</label>' : '') + '</div>';
    }).join('');
  }

  function entitySelectHtml(id, entities, cur) {
    cur = cur || '';
    var list = entities || [], known = list.some(function (e) { return e && e.code === cur; });
    return '<div class="rec-field"><span class="rec-lab">Entity (optional)</span>' +
      '<select class="rec-in" id="' + id + '"><option value="">— not entity-specific —</option>' +
      list.map(function (e) { return '<option value="' + esc(e.code) + '"' + (cur && e.code === cur ? ' selected' : '') + '>' + esc(e.name) + ' (' + esc(e.code) + ')</option>'; }).join('') +
      (cur && !known ? '<option value="' + esc(cur) + '" selected>' + esc(cur) + ' (on file)</option>' : '') +
      '</select></div>';
  }

  // W2-35: loans name the property they are on (property_id, which the capital rules and lender packet read).
  // properties = the list FL returned, or null when it could not be read (said so in the box, never a fake list).
  function propertySelectHtml(id, properties, cur) {
    cur = cur ? String(cur) : '';
    var list = properties || [], known = list.some(function (p) { return p && String(p.id) === cur; });
    return '<div class="rec-field"><span class="rec-lab">Property (optional)</span>' +
      '<select class="rec-in" id="' + id + '"><option value="">— not tied to a property —</option>' +
      list.map(function (p) { return '<option value="' + esc(p.id) + '"' + (cur && String(p.id) === cur ? ' selected' : '') + '>' + esc(p.address || 'Property') + '</option>'; }).join('') +
      (cur && !known ? '<option value="' + esc(cur) + '" selected>The property already linked (not in your list)</option>' : '') +
      '</select>' +
      (properties == null ? '<span class="rec-hint">Your properties couldn’t be loaded just now, so none are listed. Reload to try again.</span>'
        : (!list.length ? '<span class="rec-hint">No properties on file yet. Add one in Property File to link it here.</span>' : '')) +
      '</div>';
  }

  function formHtml(cfg, entities, properties) {
    var entSel = cfg.entityLink ? entitySelectHtml('rec-entity', entities, '') : '';
    var propSel = cfg.propertyLink ? propertySelectHtml('rec-property', properties, '') : '';
    return '<div class="card rec-form" id="rec-form">' +
      '<div class="section-label">ADD A RECORD</div>' +
      '<div class="rec-grid">' +
        '<div class="rec-field full"><span class="rec-lab">' + esc(cfg.labelLabel || 'Name / label') + '</span>' +
          '<input class="rec-in" id="rec-label" placeholder="required"></div>' +
        entSel + propSel + fieldsHtml(cfg, ADD) +
        '<div class="rec-field full"><span class="rec-lab">Notes (optional)</span>' +
          '<textarea class="rec-in" id="rec-notes" rows="2" placeholder=""></textarea></div>' +
      '</div>' +
      (cfg.retentionDefault ? '<div class="rec-hint" style="margin-top:8px">Retention: <b>' + esc(plainWords('retention', cfg.retentionDefault, cfg.retentionDefault)) + '</b> · documents file into Administration → Document Navigator.</div>' : '') +
      '<button type="button" class="rec-save" id="rec-save">Save record</button>' +
      '<div class="rec-msg" id="rec-msg"></div>' +
    '</div>';
  }

  // ── what a card shows ──────────────────────────────────────────────────────────────────────
  // A key that names the last digits of an account (or one of the account-number keys FL holds to last 4) is shown as
  // its last four only: a longer number on file is never put on the screen in full.
  function lastDigitsKey(key) {
    return /last_?4|last_?four|ssn_?4/i.test(key) || /^(account_number|acct_number|account_no|card_number)$/i.test(key);
  }
  function shownValue(key, val) {
    if (val == null || val === '') return '';
    var s;
    if (typeof val === 'object') { try { s = JSON.stringify(val); } catch (e) { s = String(val); } } else s = String(val);
    if (lastDigitsKey(key)) {
      var dg = s.replace(/[^0-9]/g, '');
      if (dg.length > 4) return '•••• ' + dg.slice(-4) + ' (a longer number is on file)';
    }
    return s;
  }
  function keyWords(key) {
    var L = window.FLLabels;
    if (L && typeof L.humanize === 'function') { var w = L.humanize(key); if (w) return w; }
    return String(key);
  }
  // the details keys the page's form does not know, in the order the server sent them
  function extraKeys(cfg, d) {
    var known = {};
    cfg.fields.forEach(function (f) { known[f.key] = 1; });
    return Object.keys(d || {}).filter(function (k) { return !known[k] && d[k] != null && d[k] !== ''; });
  }

  // a money box (its label says "($") reads as money on the card: 183000 is $183,000. Anything not a number is left as it is.
  function dollars(f, val) {
    if (f.type !== 'number' || !/\(\$/.test(f.label || '') || !/^-?\d+(\.\d+)?$/.test(String(val))) return '';
    var p = String(val).replace('-', '').split('.');
    return (+val < 0 ? '-$' : '$') + p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (p[1] ? '.' + (p[1] + '0').slice(0, Math.max(2, p[1].length)) : '');
  }
  function detailRow(f, val) {
    if (val == null || val === '') return '';
    if (f.type === 'yes') {
      return '<div class="rec-dl"><span>' + esc(f.label) + '</span><b>' +
        esc(val === true ? (f.yes || 'Yes') : shownValue(f.key, val) + ' (not counted: not recorded with this box)') + '</b></div>';
    }
    return '<div class="rec-dl"><span>' + esc(f.label) + '</span><b>' + esc(dollars(f, val) || shownValue(f.key, val)) + esc(f.suffix || '') + '</b></div>';
  }

  function propertyWords(st, id) {
    var p = (st.properties || []).filter(function (x) { return x && String(x.id) === String(id); })[0];
    return p && p.address ? p.address : 'A property';
  }

  // the inside of a card (the card element itself carries data-rec, so an edit can redraw just this one)
  function cardInnerHtml(st, r, note) {
    var cfg = st.cfg, d = r.details || {};
    var rows = cfg.fields.map(function (f) { return detailRow(f, d[f.key]); }).join('');
    var xs = extraKeys(cfg, d);
    var extra = xs.length ? '<div class="rec-extra-head">ALSO ON FILE</div><div class="rec-details">' +
      xs.map(function (k) { return '<div class="rec-dl"><span>' + esc(keyWords(k)) + '</span><b>' + esc(shownValue(k, d[k])) + '</b></div>'; }).join('') + '</div>' : '';
    var ent = r.entity_code ? '<span class="rec-ent">' + esc(r.entity_code) + '</span>' : '';
    var prop = r.property_id ? '<span class="rec-prop">' + esc(propertyWords(st, r.property_id)) + '</span>' : '';
    var ret = r.retention ? '<span class="rec-ret">' + esc(plainWords('retention', r.retention, 'retain: ' + r.retention)) + '</span>' : '';
    var acts = r.id ? '<span class="rec-acts">' +
      '<button type="button" class="rec-edit-btn" data-id="' + esc(r.id) + '" title="Correct this record">✎ Edit</button>' +
      '<button type="button" class="rec-del" data-id="' + esc(r.id) + '" title="Delete this record">🗑 Delete</button></span>' : '';
    // documents: the shared strip lists what FL has attached to THIS record (mounted after the card is drawn)
    var docs = r.id ? '<div class="rec-docs"><div>📎 Documents</div><div class="rec-docs-host"></div></div>' : '';
    return '<div class="rec-top"><span class="rec-label">' + esc(r.label || '(untitled)') + '</span>' + ent + prop + ret + acts + '</div>' +
      (note ? '<div class="rec-saved">' + note + '</div>' : '') +
      ((rows || extra) ? (rows ? '<div class="rec-details">' + rows + '</div>' : '') + extra
        : '<div class="small muted" style="margin-top:6px">No fields recorded yet — that\'s fine, you can fill them later.</div>') +
      (r.notes ? '<div class="rec-notes">' + esc(r.notes) + '</div>' : '') +
      docs;
  }

  function recordCardHtml(st, r) {
    return '<div class="card rec-card" data-rec="' + esc(r.id == null ? '' : r.id) + '">' + cardInnerHtml(st, r) + '</div>';
  }

  // ── the documents strip on each card ───────────────────────────────────────────────────────
  // Up to STRIP_AUTO cards load their documents at once; past that a card offers "Show documents", so a long list does
  // not send dozens of requests the moment the page opens.
  var STRIP_AUTO = 12;
  // Kinds whose records carry no clearance gate (patch 039: vendor is 'none'). Only these file a card's uploads under the
  // record's company. A gated kind's record (bank account, loan, personal information) is hidden from a member without
  // the financials clearance, and a plain document under that company would not be: so its uploads carry no company and
  // reach others only through this record's own (gated) link. A kind not listed here is treated as gated.
  var OPEN_DOC_KINDS = { vendor: 1 };
  function mountDocs(st, card, force) {
    var host = card && card.querySelector ? card.querySelector('.rec-docs-host') : null;
    var id = card ? card.getAttribute('data-rec') : '';
    if (!host || !id) return;
    var LD = window.flLinkedDocs;
    if (!LD || typeof LD.mountStrip !== 'function') {
      host.textContent = 'Documents for this record are kept in Administration → Document Navigator.';
      return;
    }
    if (!force && st.stripCount >= STRIP_AUTO) {
      host.innerHTML = '<button type="button" class="rec-docs-show">Show documents</button>';
      return;
    }
    st.stripCount++;
    var rec = findRec(st.list, id);
    try {
      LD.mountStrip(host, {
        target: 'admin_record:' + id, canUpload: true,
        entity_code: (OPEN_DOC_KINDS[st.cfg.kind] && rec && rec.entity_code) || undefined,
        source: 'records-' + st.cfg.kind,
        emptyText: 'No documents attached to this record yet.',
      });
    } catch (e) { host.textContent = 'Documents couldn’t be loaded right now. Reload to try again.'; }
  }
  function findRec(list, id) {
    for (var i = 0; i < (list || []).length; i++) if (String(list[i].id) === String(id)) return list[i];
    return null;
  }
  function cardFor(id) {
    var cards = document.querySelectorAll('#rec-list .rec-card');
    for (var i = 0; i < cards.length; i++) if (cards[i].getAttribute('data-rec') === String(id)) return cards[i];
    return null;
  }

  function buildPayload(cfg) {
    var p = { kind: cfg.kind };
    var invalid = [];                                         // {label, msg}: a field that blocks the save (never save-and-drop)
    var labelEl = document.getElementById('rec-label');
    if (labelEl && labelEl.value.trim()) p.label = labelEl.value.trim();
    var details = {};
    cfg.fields.forEach(function (f) {
      var el = document.querySelector('#rec-form [data-k="' + f.key + '"]');
      if (!el) return;
      var v = el.value == null ? '' : ('' + el.value).trim();
      if (v === '') return;                                   // blank -> omit -> UNKNOWN
      var spec = digitSpec(f);
      if (spec) {
        // TD-216: the declared digit rule, checked once more at the save — the handlers keep the box clean while typing,
        // but a short entry is only wrong once the person is done, and nothing leaves the browser that FL would refuse
        var c = digitCheck(v, spec);
        if (c.nonDigits || c.over) { var m = digitWhy(f, spec, c.nonDigits ? 'letters' : 'paste', c.n); fieldMsg(f, m, 'err'); invalid.push({ label: f.label, msg: m }); }
        else if (c.short) { var sm = digitWhy(f, spec, 'short', c.n); fieldMsg(f, sm, 'err'); invalid.push({ label: f.label, msg: sm }); }
        else details[f.key] = c.digits;
      } else if (f.type === 'number') {
        // People type money/rates with $, commas, %, spaces. Tolerate those instead of SILENTLY
        // dropping the value on parse failure — the old `if (isFinite(+v))` turned "1,250" into a
        // dropped field while still reporting "✓ Saved" (silent data loss). Clean, then require a
        // real number; anything else BLOCKS the save (below) rather than vanishing.
        var cleaned = v.replace(/[$,\s%]/g, '');
        if (/^-?\d*\.?\d+$/.test(cleaned)) details[f.key] = parseFloat(cleaned);  // a typed 0 kept
        else invalid.push({ label: f.label, msg: 'Enter digits only for <b>' + esc(f.label) + '</b>. Use a plain number like 1250 or 3.75 — remove commas, $ and %.' });
      } else if (f.type === 'yes') {
        if (v === 'yes') details[f.key] = true;               // the boolean, never the word
      } else details[f.key] = v;
    });
    if (Object.keys(details).length) p.details = details;
    if (cfg.entityLink) { var e = document.getElementById('rec-entity'); if (e && e.value) p.entity_code = e.value; }
    if (cfg.propertyLink) { var pe = document.getElementById('rec-property'); if (pe && pe.value) p.property_id = pe.value; }
    if (cfg.retentionDefault) p.retention = cfg.retentionDefault;
    var notesEl = document.getElementById('rec-notes');
    if (notesEl && notesEl.value.trim()) p.notes = notesEl.value.trim();
    return { payload: p, invalid: invalid };
  }

  // ── TD-257: an empty list is not always "nothing exists" ──────────────────────────────────
  // FL answers 200 [] both to a person whose account has no records of this kind AND to a person who simply cannot see
  // the ones filed under companies she was not given. shared/fl-access.js estimates which (the same fact the Entities
  // screen uses); this file only chooses the words. Without that file on the page the words stay as they were.
  function emptyWords(cfg, fact) {
    var t = esc(cfg.title.toLowerCase());
    var plain = 'No ' + t + ' records yet. Add one above — or let TARS gather them during setup.';
    if (fact === 'checking') return 'No ' + t + ' records on file for you. Checking what your account can see…';
    if (!fact || fact.kind === 'has' || fact.kind === 'empty' || fact.kind === 'signed-out') return plain;
    if (fact.kind === 'none') {
      // the frozen no-access wording, exactly
      return 'No ' + t + ' records you can see. ' + esc("You don't have access to any companies yet.") + ' ' +
        esc('Ask the owner of this account to give you access.') + ' Records you add yourself will show here.';
    }
    return 'No ' + t + ' records you can see yet. Records filed under a company you have not been given stay hidden from you; ' +
      'if you expected some here, ask the owner of this account whether they are shared with you.';
  }

  function renderList(st) {
    var cfg = st.cfg, records = st.list;
    var host = document.getElementById('rec-list');
    if (!host) return;
    // an edit form open while the list is redrawn (a record added or deleted) is carried over to its card as it is, with
    // what was typed; it is dropped only when its record is no longer in the list (C-3)
    var keepId = st.editing, keep = keepId ? document.getElementById('rec-edit') : null;
    st.editing = null;
    st.stripCount = 0;
    var seq = ++st.renderSeq;
    if (!records || !records.length) {
      var A = window.flAccess;
      var reads = !!(A && typeof A.read === 'function');
      host.innerHTML = '<div class="small muted rec-empty" style="padding:6px 2px">' + emptyWords(cfg, reads ? 'checking' : null) + '</div>';
      if (reads) {
        var settled = function (fact) {
          if (seq !== st.renderSeq) return;                 // the list was redrawn meanwhile (a record was added)
          var box = host.querySelector('.rec-empty');
          if (box) box.innerHTML = emptyWords(cfg, fact || { kind: 'unknown' });
        };
        try { A.read().then(settled, function () { settled({ kind: 'unknown' }); }); }
        catch (e) { settled({ kind: 'unknown' }); }
      }
      return;
    }
    host.innerHTML = '<div class="section-label">ON FILE (' + records.length + ')</div>' +
      records.map(function (r) { return recordCardHtml(st, r); }).join('');
    if (keep) {
      var kc = cardFor(keepId);
      if (kc) { kc.innerHTML = ''; kc.appendChild(keep); st.editing = keepId; }
    }
    var cards = host.querySelectorAll('.rec-card');
    for (var i = 0; i < cards.length; i++) {
      if (!st.editing || cards[i].getAttribute('data-rec') !== String(st.editing)) mountDocs(st, cards[i], false);
    }
  }

  function showAuth(cfg) {
    var expired = window.flApi && flApi.authExpired && flApi.authExpired();
    var box = document.getElementById('rec-auth');
    if (!box) return;
    box.style.display = 'block';
    box.innerHTML = '<div class="section-label">' + (expired ? 'SESSION EXPIRED' : 'SIGN IN REQUIRED') + '</div>' +
      '<div class="small">' + (expired
        ? 'Your session expired (sign-ins last about an hour). <b>Sign in to the Command Center again</b> to view and edit these records. <span class="muted">Your saved data is safe — this is only a re-login.</span>'
        : 'These are source-of-truth records, so they\'re saved to your account (not this browser). <b>Sign in to the Command Center</b> to view and edit them. Admins and members see only what they\'re granted.') +
      '</div>';
  }

  // Signed in, and FL refused these records to this account (403 — e.g. a member without the clearance these kinds need).
  // That is a permission answer: the person is not told to sign in, and not told anything is broken.
  function showRefused(cfg) {
    var box = document.getElementById('rec-auth');
    if (!box) return;
    box.style.display = 'block';
    box.innerHTML = '<div class="section-label">NO ACCESS</div>' +
      '<div class="small">' + esc(cfg.title) + ' records aren’t shared with your account. <b>Ask the owner of this account for access to these records.</b> ' +
      '<span class="muted">Your sign-in is fine — this is about what your account may see.</span></div>';
  }

  function mount(cfg) {
    var rootId = cfg.rootId || 'rec-root';
    var root = document.getElementById(rootId);
    if (!root) return;
    if (!document.getElementById('fl-rec-css')) {
      var st0 = document.createElement('style'); st0.id = 'fl-rec-css'; st0.textContent = CSS; document.head.appendChild(st0);
    }
    root.innerHTML =
      '<div class="art-head">' + esc(cfg.icon || '🗂️') + ' ' + esc(cfg.title) + '</div>' +
      // cfg.blurb is the page's own fixed markup (it carries <b> and entities), written in the tile's
      // index.html. It is never data from the API or from a person, which is why it alone is not escaped.
      (cfg.blurb ? '<div class="preview-banner rec-blurb">' + cfg.blurb + '</div>' : '') +
      '<div class="card" id="rec-auth" style="display:none"></div>' +
      '<div id="rec-form-host"></div>' +
      '<div id="rec-loading" class="small muted" style="padding:8px 2px">Loading…</div>' +
      '<div id="rec-list"></div>' +
      // plain words for a non-technical owner: no route names, no database terms (B6)
      '<div class="wire-note" style="text-align:center;margin-top:14px">Saved to your account as: ' + esc(plainWords('record_kind', cfg.kind, 'kind=' + cfg.kind)) + '. Only people given access to your account can see it. A blank field means not known yet; a typed 0 is a real zero.</div>';

    if (!(window.flApi && window.flApi.authed && window.flApi.authed())) {
      document.getElementById('rec-loading').style.display = 'none';
      showAuth(cfg);
      return;
    }

    var loaders = [window.flRecords.listX(cfg.kind)];
    loaders.push(cfg.entityLink && window.flEntities ? window.flEntities.list() : Promise.resolve(null));
    // a property list that cannot be read is null (the dropdown says so), never a reason to hide the records
    loaders.push(cfg.propertyLink && window.flProperties
      ? Promise.resolve().then(function () { return window.flProperties.list(); }).then(function (p) { return Array.isArray(p) ? p : null; }, function () { return null; })
      : Promise.resolve(null));

    Promise.all(loaders).then(function (res) {
      document.getElementById('rec-loading').style.display = 'none';
      var rx = res[0], entities = res[1];             // rx = {ok, status, data} (status-carrying)
      if (!rx || !rx.ok) {
        // Honest per-status — NEVER a false-empty "no records yet" on a transient error:
        if (rx && rx.status === 403 && window.flApi && flApi.authed()) {
          showRefused(cfg); return;                   // signed in, and refused: a permission answer, not a sign-in one
        }
        if (!rx || rx.status === 401 || (window.flApi && !flApi.authed())) {
          showAuth(cfg); return;                      // signed-out / expired
        }
        var eh = document.getElementById('rec-list');
        if (eh) eh.innerHTML = '<div class="small err">Couldn\'t load your records just now (the ' +
          'service didn\'t answer). Reload in a moment — nothing was lost.</div>';
        return;
      }
      // one shared state: save, edit and delete all change st.list
      var st = { cfg: cfg, list: rx.data || [], entities: entities || [], properties: res[2], editing: null, editSeq: 0, stripCount: 0, renderSeq: 0 };
      document.getElementById('rec-form-host').innerHTML = formHtml(cfg, st.entities, st.properties);
      wireDigitGuards(cfg, ADD);                      // TD-216: declared digit constraints refuse in the browser, with a sentence
      renderList(st);
      var saveBtn = document.getElementById('rec-save');
      if (saveBtn) saveBtn.addEventListener('click', function () { save(st); });
      // The card buttons are wired by delegation so they survive every re-render of the list.
      var listHost = document.getElementById('rec-list');
      if (listHost) listHost.addEventListener('click', function (ev) {
        var t = ev.target && ev.target.closest ? ev.target : null;
        if (!t) return;
        var b;
        if ((b = t.closest('.rec-del'))) remove(st, b.getAttribute('data-id'));
        else if ((b = t.closest('.rec-edit-btn'))) openEdit(st, b.getAttribute('data-id'));
        else if ((b = t.closest('.rec-esave'))) saveEdit(st);
        else if ((b = t.closest('.rec-ecancel'))) closeEdit(st, '');
        else if ((b = t.closest('.rec-docs-show'))) mountDocs(st, b.closest('.rec-card'), true);
      });
    }).catch(function () {
      document.getElementById('rec-loading').style.display = 'none';
      if (window.flApi && !flApi.authed()) showAuth(cfg);
      else { var h = document.getElementById('rec-list'); if (h) h.innerHTML = '<div class="small err">Could not load records. Confirm your access scope, then reload.</div>'; }
    });
  }

  function save(st) {
    var cfg = st.cfg, current = st.list;
    var btn = document.getElementById('rec-save'), msg = document.getElementById('rec-msg');
    var built = buildPayload(cfg);
    var payload = built.payload;
    if (built.invalid.length) {                               // never save-and-drop a field: say which, and why
      msg.innerHTML = '<span class="err">Nothing was saved.</span> ' + built.invalid.map(function (i) { return i.msg; }).join(' ');
      return;
    }
    if (!payload.label) { msg.innerHTML = '<span class="err">A name/label is required.</span>'; return; }
    btn.disabled = true; msg.innerHTML = 'Saving…';
    window.flRecords.create(payload).then(function (res) {
      btn.disabled = false;
      if (!res) {
        if (window.flApi && !flApi.authed()) msg.innerHTML = '<span class="err">Session expired.</span> Sign in again, then re-save — your entries are still here.';
        else msg.innerHTML = '<span class="err">Save failed.</span> If you linked an entity, confirm it\'s in your scope, then retry.';
        return;
      }
      msg.innerHTML = '<span class="ok">✓ Saved.</span> Filed to your account' + (res.entity_code ? ' under ' + esc(res.entity_code) : '') + '.';
      current.unshift(res);
      renderList(st);
      // reset the add-form for the next entry
      var form = document.getElementById('rec-form');
      if (form) form.querySelectorAll('input,select,textarea').forEach(function (el) { if (el.tagName === 'SELECT') el.selectedIndex = 0; else { el.value = ''; if (el.dataset && 'ok' in el.dataset) el.dataset.ok = ''; } });
      cfg.fields.forEach(function (f) { if (digitSpec(f)) fieldMsg(f, '', '', ADD); });
    });
  }

  function remove(st, id) {
    if (!id) return;
    var current = st.list;
    var msg = document.getElementById('rec-msg');
    if (!window.confirm('Delete this record permanently? This can\'t be undone.')) return;
    window.flRecords.del(id).then(function (res) {
      if (!res) {
        if (msg) {
          if (window.flApi && !flApi.authed())
            msg.innerHTML = '<span class="err">Session expired.</span> Sign in again, then retry — nothing was deleted.';
          else
            msg.innerHTML = '<span class="err">Delete failed.</span> Only the record’s creator or an admin can delete it.';
        }
        return;
      }
      for (var i = 0; i < current.length; i++) {
        if (String(current[i].id) === String(id)) { current.splice(i, 1); break; }
      }
      renderList(st);
      if (msg) msg.innerHTML = '<span class="ok">✓ Deleted.</span> The record was removed from your account.';
    });
  }

  // ── Edit (W2-35) ───────────────────────────────────────────────────────────────────────────
  function strOf(v) {
    if (v == null) return '';
    if (typeof v === 'object') { try { return JSON.stringify(v); } catch (e) { return String(v); } }
    return String(v).trim();
  }

  // What the edit form opens with. A digit field whose stored value is longer than the box takes (a full account number
  // filed before the last-4 rule) opens EMPTY with a sentence: the number is never put on the screen, and leaving the box
  // blank removes it on save — the only way out of the "already on file" refusal FL gives every edit of such a record.
  // A stored date the date box cannot show (a timestamp an AI-filed row carries, '06/01/2031') would open the box empty —
  // a browser drops any value that is not a real YYYY-MM-DD — and an untouched empty box must never erase it (C-1). A
  // timestamp whose first ten characters are a real date opens on that day; anything else opens empty with a sentence,
  // is marked `hidden`, is kept unless a new date is picked, and is removed only by its own "Remove" tick.
  function isoDay(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(String(s));
    if (!m) return '';
    var y = +m[1], mo = +m[2], dd = +m[3], t = new Date(Date.UTC(y, mo - 1, dd));
    return (t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === dd) ? m[0].slice(0, 10) : '';
  }
  function editStart(cfg, rec) {
    var d = rec.details || {}, vals = {}, notes = {}, hidden = {};
    cfg.fields.forEach(function (f) {
      var v = d[f.key];
      if (v == null || v === '') { vals[f.key] = ''; return; }
      var spec = digitSpec(f);
      if (spec) {
        var c = digitCheck(typeof v === 'object' ? '' : v, spec);
        if (c.over || typeof v === 'object') {
          vals[f.key] = '';
          notes[f.key] = '<b>' + esc(f.label) + '</b> on file holds ' + (c.n || 'a value with no') + ' digits — this box takes ' +
            (spec.exact ? 'exactly ' + spec.max : spec.min + ' to ' + spec.max) + (f.why ? ' (' + esc(f.why) + ')' : '') +
            '. It is not shown here. Type the right digits, or leave the box blank to remove it when you save.';
        } else vals[f.key] = c.digits;
        return;
      }
      if (f.type === 'yes') {
        if (v === true) { vals[f.key] = 'yes'; return; }
        vals[f.key] = ''; hidden[f.key] = 1;
        notes[f.key] = '<b>' + esc(f.label) + '</b> on file reads “' + esc(shownValue(f.key, v)) + '”, which does not count. ' +
          'Pick “' + esc(f.yes || 'Yes') + '” to record it, or tick “Remove it from this record”.';
        return;
      }
      if (f.type === 'date') {
        var day = typeof v === 'string' ? isoDay(v.trim()) : '';
        if (day) { vals[f.key] = day; return; }
        vals[f.key] = ''; hidden[f.key] = 1;
        notes[f.key] = '<b>' + esc(f.label) + '</b> on file reads “' + esc(shownValue(f.key, v)) + '”, which this date box cannot show. ' +
          'It stays as it is unless you pick a new date here, or tick “Remove it from this record”.';
        return;
      }
      vals[f.key] = strOf(v);
    });
    return { vals: vals, notes: notes, hidden: hidden };
  }

  function editFormHtml(st, rec) {
    var cfg = st.cfg, d = rec.details || {}, start = editStart(cfg, rec);
    var xs = extraKeys(cfg, d);
    var extra = xs.length ? '<div class="rec-field full"><span class="rec-lab">Also on file</span>' +
      xs.map(function (k) {
        return '<div class="rec-xrow"><span>' + esc(keyWords(k)) + '</span><b>' + esc(shownValue(k, d[k])) + '</b>' +
          '<label><input type="checkbox" class="rec-xdel" data-x="' + esc(k) + '"> Remove from this record</label>' +
          '<span class="rec-fieldmsg rec-xmsg" data-x="' + esc(k) + '" aria-live="polite"></span></div>';
      }).join('') + '</div>' : '';
    return '<div class="rec-form" id="rec-edit" data-id="' + esc(rec.id) + '">' +
      '<div class="section-label">CORRECT THIS RECORD</div>' +
      '<div class="rec-grid">' +
        '<div class="rec-field full"><span class="rec-lab">' + esc(cfg.labelLabel || 'Name / label') + '</span>' +
          '<input class="rec-in" id="rec-elabel" placeholder="required" value="' + esc(rec.label || '') + '"></div>' +
        (cfg.entityLink ? entitySelectHtml('rec-eentity', st.entities, rec.entity_code || '') : '') +
        (cfg.propertyLink ? propertySelectHtml('rec-eproperty', st.properties, rec.property_id || '') : '') +
        fieldsHtml(cfg, EDIT, start.vals, start.notes, start.hidden) + extra +
        '<div class="rec-field full"><span class="rec-lab">Notes (optional)</span>' +
          '<textarea class="rec-in" id="rec-enotes" rows="2" placeholder="">' + esc(rec.notes || '') + '</textarea></div>' +
      '</div>' +
      '<div class="rec-hint" style="margin-top:8px">Emptying a box removes that field from the record (it becomes not known). Only what you change is sent.</div>' +
      '<div class="rec-ebar"><button type="button" class="rec-save rec-esave">Save changes</button>' +
        '<button type="button" class="rec-ecancel">Cancel</button></div>' +
      '<div class="rec-msg" id="rec-emsg"></div>' +
    '</div>';
  }

  // The change set: only what differs from the record as the server sent it. A box that held a value and is now empty is
  // null (removes that field); an untouched box is not sent at all, so a stored value the form would read differently
  // (a rate kept as "Prime + 1.5%") is never rewritten or refused by an edit that did not touch it.
  function buildEdit(st, rec) {
    var cfg = st.cfg, d = rec.details || {}, patch = {}, details = {}, invalid = [], start = editStart(cfg, rec);
    // a one-line box cannot hold a line break: the browser removes them from the value it opens with, so a stored value
    // that had one reads back without it and is still untouched (C-2)
    var oneLine = function (s) { return String(s).replace(/[\r\n]/g, '').trim(); };
    var labelEl = document.getElementById('rec-elabel');
    if (labelEl) {
      var lv = String(labelEl.value == null ? '' : labelEl.value).trim();
      if (!lv) invalid.push({ label: 'name', msg: 'A name/label is required.' });
      else if (lv !== strOf(rec.label) && lv !== oneLine(strOf(rec.label))) patch.label = lv;
    }
    cfg.fields.forEach(function (f) {
      var el = boxFor(f, EDIT);
      if (!el) return;
      var v = el.value == null ? '' : ('' + el.value).trim();
      var orig = d[f.key], origStr = strOf(orig), had = !(orig == null || orig === '');
      var spec = digitSpec(f);
      if (f.type === 'yes') {                                        // W5-06b: the boolean true, or removed
        if (v === 'yes') { if (orig !== true) details[f.key] = true; }
        else if (!start.hidden[f.key] && had) details[f.key] = null;
        return;
      }
      if (start.hidden[f.key]) { if (v !== '') details[f.key] = v; return; }   // the box never showed it: empty keeps it (C-1)
      if (v === '') { if (had) details[f.key] = null; return; }     // emptied -> null -> removed (UNKNOWN)
      if (spec) {
        var c = digitCheck(v, spec);
        if (c.nonDigits || c.over) { var m = digitWhy(f, spec, c.nonDigits ? 'letters' : 'paste', c.n); fieldMsg(f, m, 'err', EDIT); invalid.push({ label: f.label, msg: m }); }
        else if (c.short) { var sm = digitWhy(f, spec, 'short', c.n); fieldMsg(f, sm, 'err', EDIT); invalid.push({ label: f.label, msg: sm }); }
        else if (c.digits !== origStr.replace(/[^0-9]/g, '') || typeof orig === 'object') details[f.key] = c.digits;
        return;
      }
      if (v === origStr || v === start.vals[f.key]) return;          // untouched (a date opens on its day: C-1)
      if (f.type !== 'textarea' && f.type !== 'select' && v === oneLine(origStr)) return;   // C-2
      if (f.type === 'number') {
        var cleaned = v.replace(/[$,\s%]/g, '');
        if (/^-?\d*\.?\d+$/.test(cleaned)) {
          var n = parseFloat(cleaned);
          if (!(typeof orig === 'number' && orig === n)) details[f.key] = n;   // a typed 0 kept
        } else {
          var nm = 'Enter digits only for <b>' + esc(f.label) + '</b>. Use a plain number like 1250 or 3.75 — remove commas, $ and %.';
          fieldMsg(f, nm, 'err', EDIT); invalid.push({ label: f.label, msg: nm });
        }
        return;
      }
      details[f.key] = v;
    });
    var xs = document.querySelectorAll('#rec-edit .rec-xdel');
    for (var i = 0; i < xs.length; i++) if (xs[i].checked) details[xs[i].getAttribute('data-x')] = null;
    if (Object.keys(details).length) patch.details = details;
    if (cfg.entityLink) {
      var e = document.getElementById('rec-eentity');
      if (e && (e.value || '') !== (rec.entity_code || '')) patch.entity_code = e.value || null;
    }
    if (cfg.propertyLink) {
      var p = document.getElementById('rec-eproperty');
      if (p && (p.value || '') !== String(rec.property_id || '')) patch.property_id = p.value || null;
    }
    var ne = document.getElementById('rec-enotes');
    if (ne) {
      var nv = String(ne.value == null ? '' : ne.value).trim();
      if (nv !== strOf(rec.notes)) patch.notes = nv || null;
    }
    return { patch: patch, invalid: invalid };
  }

  // FL's 422 for details is one sentence, "invalid details for kind 'loan' — maturity: <problem>; payment: <problem>"
  // (src/services/admin_record_kinds.py problems_detail). Split it back into one problem per field key. A validation
  // answer from the request parser (a list of {loc, msg}) and any other sentence go to the general line.
  function serverProblems(detail) {
    var out = { fields: {}, general: [] };
    if (Array.isArray(detail)) {
      detail.forEach(function (e) {
        var loc = (e && e.loc) || [], key = loc.length ? loc[loc.length - 1] : '';
        var m = e && e.msg ? String(e.msg) : 'not accepted';
        out.general.push(typeof key === 'string' && key && key !== 'body' ? keyWords(key) + ': ' + m : m);
      });
      return out;
    }
    if (typeof detail !== 'string' || !detail) return out;
    var at = detail.indexOf(' — ');
    if (/^invalid details for kind/.test(detail) && at >= 0) {
      detail.slice(at + 3).split(/; (?=[A-Za-z0-9_]+: )/).forEach(function (part) {
        var m = part.match(/^([A-Za-z0-9_]+): ([\s\S]*)$/);
        if (m) out.fields[m[1]] = m[2]; else out.general.push(part);
      });
      return out;
    }
    out.general.push(detail);
    return out;
  }
  function problemWords(label, p) {
    var s = String(p).replace(/\.\s*$/, '');
    var onFile = /^already on file: /.test(s);
    if (onFile) s = s.replace(/^already on file: /, '');
    return '<b>' + esc(label) + '</b>: ' + (onFile
      ? 'the value already on file is not accepted any more (' + esc(s) + '). Correct it or empty the box, then save again.'
      : esc(s) + '.');
  }

  function patchRecord(id, patch) {
    var R = window.flRecords;
    if (R && typeof R.updateX === 'function') return Promise.resolve(R.updateX(id, patch));
    if (window.flApi && typeof flApi.callX === 'function') {
      return Promise.resolve(flApi.callX('PATCH', '/api/admin-records/' + encodeURIComponent(id), patch));
    }
    return Promise.resolve({ ok: false, status: 0, data: null });
  }

  var SAVING_NOTE = 'Saving your change…';

  // a card whose save is still on its way: say so on the card (what it shows may be about to change)
  function redrawCard(st, id, note) {
    var c = cardFor(id), r = findRec(st.list, id);
    if (c && r) { c.innerHTML = cardInnerHtml(st, r, note); mountDocs(st, c, true); }
  }

  function openEdit(st, id) {
    if (!id) return;
    // V1-1: a form opened while this card's save is on its way would start from the old values, and the next save
    // would quietly put them back; Edit waits until the answer is in
    if (st.saving && st.saving[id]) {
      if (st.editing !== id) redrawCard(st, id, SAVING_NOTE + ' Edit opens once it has saved.');
      return;
    }
    if (st.editing && st.editing !== id) closeEdit(st, '');   // one card at a time; the other goes back as it was
    var rec = findRec(st.list, id), card = cardFor(id);
    if (!rec || !card) return;
    st.editing = id;
    st.editSeq = (st.editSeq || 0) + 1;
    card.innerHTML = editFormHtml(st, rec);
    wireDigitGuards(st.cfg, EDIT);
    var lab = document.getElementById('rec-elabel');
    if (lab && typeof lab.focus === 'function') { try { lab.focus(); } catch (e) {} }
  }

  function closeEdit(st, note) {
    var id = st.editing;
    st.editing = null;
    if (!id) return;
    if (!note && st.saving && st.saving[id]) note = SAVING_NOTE;
    redrawCard(st, id, note);
  }

  function saveEdit(st) {
    var id = st.editing, rec = findRec(st.list, id);
    var msg = document.getElementById('rec-emsg'), btn = document.querySelector('#rec-edit .rec-esave');
    if (!rec || !msg) return;
    // a new attempt starts clean: the last answer's per-field lines are cleared before the boxes are checked again
    st.cfg.fields.forEach(function (f) { fieldMsg(f, '', '', EDIT); });
    var xm = document.querySelectorAll('#rec-edit .rec-xmsg');
    for (var i = 0; i < xm.length; i++) { xm[i].innerHTML = ''; xm[i].className = 'rec-fieldmsg rec-xmsg'; }
    var built = buildEdit(st, rec);
    if (built.invalid.length) {
      msg.innerHTML = '<span class="err">Nothing was saved.</span> ' + built.invalid.map(function (x) { return x.msg; }).join(' ');
      return;
    }
    if (!Object.keys(built.patch).length) { msg.innerHTML = 'Nothing changed, so nothing was sent.'; return; }
    if (btn) btn.disabled = true;
    msg.innerHTML = 'Saving…';
    var seq = st.editSeq;
    // the form may be closed (Cancel, Edit on another card) or replaced while the answer is on its way (C-3)
    var live = function () { return st.editing === id && st.editSeq === seq; };
    st.saving = st.saving || {};
    st.saving[id] = true;
    var notSaved = '<span class="err">Your last change was not saved.</span> Press Edit to try again.';
    patchRecord(id, built.patch).then(function (r) {
      delete st.saving[id];
      r = r || { ok: false, status: 0, data: null };
      var open = live();
      if (open && btn) btn.disabled = false;
      if (r.ok && r.data && r.data.id != null) {
        // a save the server made is always kept: the list takes the saved record whether or not the form is still open
        for (var j = 0; j < st.list.length; j++) if (String(st.list[j].id) === String(id)) { st.list[j] = r.data; break; }
        var saved = '<span class="ok">✓ Saved changes.</span>';
        if (open) { closeEdit(st, saved); return; }
        if (st.editing !== id) redrawCard(st, id, saved);         // the card is showing: redraw it from the answer
        return;
      }
      if (open) msg.innerHTML = editRefusal(st, r);
      else if (st.editing !== id) redrawCard(st, id, notSaved);
    }, function () {
      delete st.saving[id];
      if (!live()) { if (st.editing !== id) redrawCard(st, id, notSaved); return; }
      if (btn) btn.disabled = false;
      msg.innerHTML = '<span class="err">Nothing was changed.</span> The service didn’t answer — try again in a moment.';
    });
  }

  // the words for a PATCH that did not save; per-field problems go under their boxes
  function editRefusal(st, r) {
    var st0 = r.status, detail = r.data && r.data.detail;
    var no = '<span class="err">Nothing was changed.</span> ';
    if (st0 === 422) {
      var pr = serverProblems(detail), general = pr.general.map(function (g) { return esc(g); });
      Object.keys(pr.fields).forEach(function (k) {
        var f = st.cfg.fields.filter(function (x) { return x.key === k; })[0];
        if (f && document.getElementById(EDIT.fm + f.key)) { fieldMsg(f, problemWords(f.label, pr.fields[k]), 'err', EDIT); return; }
        var rows = document.querySelectorAll('#rec-edit .rec-xmsg'), shown = false;
        for (var i = 0; i < rows.length; i++) {
          if (rows[i].getAttribute('data-x') === k) {
            rows[i].className = 'rec-fieldmsg rec-xmsg err';
            rows[i].innerHTML = problemWords(keyWords(k), pr.fields[k]) + ' Tick “Remove from this record” to clear it.';
            shown = true;
          }
        }
        if (!shown) general.push(problemWords(keyWords(k), pr.fields[k]));
      });
      return no + (Object.keys(pr.fields).length ? 'Fix what is marked in red, then save again. ' : 'A value was not accepted. ') + general.join(' ');
    }
    var dtext = typeof detail === 'string' ? detail : '';
    // about the chosen property, not the record (src/routes/properties.py require_visible_property): C-4
    if (st0 === 404 && /^property not found/.test(dtext)) {
      return no + 'The property you picked is no longer available to you — it may have been removed. Pick another, or reload to see your current list.';
    }
    if (st0 === 403 && /edit access to this property/.test(dtext)) {
      return no + 'You can view that property but not attach records to it. Pick another property, or ask the owner of this account for edit access to it.';
    }
    if (st0 === 403) {
      return no + (/creator|admin/i.test(String(detail || ''))
        ? 'Only the person who added this record, or an admin, can change it.'
        : 'Your account is not allowed to make that change' + (typeof detail === 'string' && detail ? ' (' + esc(detail) + ')' : '') + '.');
    }
    if (st0 === 404) return no + 'This record is no longer on file for you — it may have been deleted. Reload to see the current list.';
    if (st0 === 401 || (window.flApi && flApi.authed && !flApi.authed())) {
      return '<span class="err">Session expired.</span> Sign in again, then save — your changes are still in the boxes.';
    }
    if (st0 === 0) return no + 'The service didn’t answer — try again in a moment.';
    if (st0 === 503 && typeof detail === 'string' && detail) return no + esc(detail);
    return no + 'The service answered with an error (' + esc(st0) + '). Try again in a moment.';
  }

  window.FLRecordsTile = {
    mount: mount,
    // for the board's node tests (tests/records_tile.test.js): the 422 splitter and the empty-state words
    _serverProblems: serverProblems, _emptyWords: emptyWords,
  };
})();
