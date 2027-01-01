/* ════════════════════════════════════════════════════════════════
   quinn.js — Quinn Auto-File drop box + proposal/ask cards (4c L1).

   FLQuinn.mount(el, {entities, onCommit}) renders, for a HIRED tenant only:
     · a drop box (optional pre-picked record kind + entity = the AFFIRMED target)
     · the draft queue: PROPOSAL cards (approve/edit/reject) and ASK cards
       (needs_input — operator affirms the target before anything is approvable)

   L1 contract surfaced in the UI (R10b):
     · the TARGET (kind + entity) is a foregrounded, affirmed control — not skimmable text
     · every extracted field is shown and editable; low-confidence fields are flagged
     · sensitive fields need explicit per-field check-offs before Approve unlocks
     · the AI's reasoning renders as a visually distinct advisory — "verify independently"
     · NOTHING commits without the operator's click; reject discards
   Requires fl-auth.js + fl-api.js (flQuinn, flDocuments) loaded first.
   ════════════════════════════════════════════════════════════════ */
(function () {
  if (window.FLQuinn) return;

  // W4-06: the kinds the extractor now files beside the original four. Labels for kinds the server adds later
  // come from GET /api/admin-records/kinds (serverKinds below) and are drawn from the kind's own name.
  var KIND_LABEL = {
    personal_info: 'Personal Information',
    bank_account: 'Accounts & Banking',
    loan: 'Loans & Lenders',
    vendor: 'Vendors & Professionals',
    tax_filing: 'Taxes',
    insurance: 'Insurance',
    entity_formation: 'Entities',
    online_account: 'Resources',
    employee: 'Employees'
  };
  var KIND_TILE = {
    personal_info: 'personal-information',
    bank_account: 'accounts-banking',
    loan: 'loans-lenders',
    vendor: 'vendors-professionals',
    tax_filing: 'taxes',
    // No insurance or entity_formation entry on purpose (W4-INT RC-4): the Insurance tile lists policies and the
    // Entities tile lists companies, and neither reads admin records, so an "Open" button there would open a screen
    // where the record just filed does not appear. Those records are found on Document Navigator.
    online_account: 'resources',
    employee: 'employees'
  };
  // The server's kind list ([{kind, readable}]) once mount() has read it; null = not read (the labels above are used).
  var serverKinds = null;
  // W4-06 intake lead drafts: a dropped invoice, COI or permit becomes the lead's own draft, filed by Quinn as
  // needs_input. The person confirms the property (and the vendor for a bill), may pick the company, and corrects
  // the plain fields; the server (committers/intake.py intake_affirm) takes exactly these keys and nothing else.
  var INTAKE = {
    propose_intake_payable: { noun: 'bill', targets: ['property_id', 'vendor_id'],
      plain: ['item', 'amount', 'due_date', 'notes'] },
    propose_intake_insurance: { noun: 'insurance policy', targets: ['property_id'],
      plain: ['carrier', 'policy_no', 'coverage_type', 'premium', 'renewal_date', 'notes'] },
    propose_intake_compliance: { noun: 'compliance item', targets: ['property_id'],
      plain: ['item', 'kind', 'due_date', 'notes'] }
  };
  var FIELD_LABEL = { property_id: 'Property', vendor_id: 'Vendor', item: 'What it is', amount: 'Amount',
    due_date: 'Due date', notes: 'Notes', carrier: 'Carrier', policy_no: 'Policy number',
    coverage_type: 'Coverage', premium: 'Premium', renewal_date: 'Renews on', kind: 'Kind' };
  var MONEY_KEYS = { amount: 1, premium: 1 };
  var DATE_KEYS = { due_date: 1, renewal_date: 1 };
  var COMPLIANCE_KINDS = ['permit', 'inspection', 'license', 'registration', 'other'];
  // The server's stand-in for a required field the reader did not get (intake_routing._PLACEHOLDER).
  var PLACEHOLDER_RE = /^\(not read from the document/;
  var LEAD_NAME = { tars: 'TARS', coach: 'Coach', reed: 'Reed', margo: 'Margo', scout: 'Scout', jordan: 'Jordan',
    dean: 'Dean', iris: 'Iris', quinn: 'Quinn', casey: 'Casey' };
  function ownStr(map, k) {
    return (typeof k === 'string' && Object.prototype.hasOwnProperty.call(map, k) && typeof map[k] === 'string') ? map[k] : null;
  }
  function isIntake(d) {
    return !!(d && typeof d.tool === 'string' && Object.prototype.hasOwnProperty.call(INTAKE, d.tool));
  }
  function kindWords(k) {
    var w = String(k || '').replace(/[_-]+/g, ' ').trim();
    return w ? w.charAt(0).toUpperCase() + w.slice(1) : '';
  }
  function labelOf(k) { return ownStr(KIND_LABEL, k) || kindWords(k); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function flOpen(id) {
    try {
      if (window.parent && window.parent !== window) {
        // the board shell is this site (same origin); never hand the message to any other origin
        window.parent.postMessage({ type: 'tcc:open-layer', layer: id }, window.location.origin);
      }
    } catch (e) {}
  }

  function kindSelect(id, selected, allowAuto) {
    return '<select id="' + id + '" data-qkindsel="1" style="background:var(--surf2,#1a1d27);border:1px solid var(--line,#2a2d3a);color:var(--txt,#e8e8ea);border-radius:7px;padding:6px 8px;font:inherit;font-size:12px">' +
      kindOptions(selected, allowAuto) + '</select>';
  }
  function kindOptions(selected, allowAuto) {
    var h = '';
    if (allowAuto) h += '<option value="">— let Quinn classify (you confirm after) —</option>';
    // the server's live kinds when they were read (a locked kind is left out), else the labels above
    var kinds = serverKinds ? serverKinds.filter(function (k) { return k.readable !== false; }).map(function (k) { return k.kind; })
      : Object.keys(KIND_LABEL);
    if (selected && kinds.indexOf(selected) < 0) kinds.push(selected);
    kinds.forEach(function (k) {
      h += '<option value="' + esc(k) + '"' + (selected === k ? ' selected' : '') + '>' + esc(labelOf(k)) + '</option>';
    });
    return h;
  }
  function entitySelect(id, entities, selected) {
    var h = '<select id="' + id + '" data-qent="1" style="background:var(--surf2,#1a1d27);border:1px solid var(--line,#2a2d3a);color:var(--txt,#e8e8ea);border-radius:7px;padding:6px 8px;font:inherit;font-size:12px">';
    h += '<option value="">— no entity (filed to you) —</option>';
    (entities || []).forEach(function (e) {
      h += '<option value="' + esc(e.code) + '"' + (selected === e.code ? ' selected' : '') + '>' + esc(e.name || e.code) + ' (' + esc(e.code) + ')</option>';
    });
    return h + '</select>';
  }

  function card(d, entities) {
    var conf = d.confidence || {};
    var args = d.args || {};
    var details = args.details || {};
    var ask = d.status === 'needs_input';
    var low = {}; (conf.low_fields || []).forEach(function (f) { low[f] = 1; });
    var problems = conf.problems || {};
    var sensitive = conf.sensitive_fields || [];
    var cid = 'q_' + d.id;

    var target =
      '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0 8px">' +
      '<span style="font-weight:800;font-size:12px;letter-spacing:.4px;color:' + (ask ? '#fbbf24' : '#34d399') + '">' +
      (ask ? '❓ NEEDS YOUR CALL' : '📋 PROPOSAL') + '</span>' +
      '<span class="small">create a</span> ' +
      (ask ? kindSelect(cid + '_kind', args.kind, false)
           : '<b>' + esc(labelOf(args.kind)) + '</b>') +
      '<span class="small">record →</span> ' +
      entitySelect(cid + '_ent', entities, args.entity_code || '') +
      '</div>';

    var fieldRows = '<div style="display:grid;grid-template-columns:130px 1fr;gap:6px 10px;align-items:center;margin:6px 0">' +
      '<span class="small dim">label</span>' +
      '<input data-qlabel="1" id="' + cid + '_label" value="' + esc(args.label || '') + '" style="background:var(--surf2,#1a1d27);border:1px solid var(--line,#2a2d3a);color:var(--txt,#e8e8ea);border-radius:7px;padding:6px 8px;font:inherit;font-size:12px">';
    Object.keys(details).forEach(function (k) {
      var flag = problems[k] ? ' <span style="color:var(--red,#f87171);font-weight:700" title="' + esc(problems[k]) + '">✖ ' + esc(problems[k]) + '</span>'
        : (low[k] ? ' <span style="color:var(--yellow,#fbbf24);font-weight:700" title="low confidence — verify">⚠ verify</span>' : '');
      fieldRows += '<span class="small dim">' + esc(k.replace(/_/g, ' ')) + flag + '</span>' +
        '<input data-qfield="' + esc(k) + '" id="' + cid + '_f_' + esc(k) + '" value="' + esc(details[k] == null ? '' : details[k]) + '" style="background:var(--surf2,#1a1d27);border:1px solid var(--line,#2a2d3a);color:var(--txt,#e8e8ea);border-radius:7px;padding:6px 8px;font:inherit;font-size:12px">';
    });
    fieldRows += '</div>';

    var acks = '';
    if (!ask && sensitive.length) {
      acks = '<div style="margin:6px 0;padding:8px 10px;border:1px solid #54470f;border-radius:8px;background:rgba(202,165,58,.07)">' +
        '<div class="small" style="font-weight:800;color:var(--yellow,#fbbf24);margin-bottom:4px">SENSITIVE FIELDS — check each after you verify it against the document</div>' +
        sensitive.map(function (f) {
          return '<label class="small" style="display:inline-flex;gap:5px;align-items:center;margin-right:12px;cursor:pointer">' +
            '<input type="checkbox" data-qack="' + esc(f) + '"> ' + esc(f) + '</label>';
        }).join('') + '</div>';
    }

    var reasoning = d.gate_rationale
      ? '<div style="margin:6px 0;padding:7px 10px;border-left:3px solid var(--purpleln,#5b4b8a);background:rgba(139,127,240,.07);border-radius:0 8px 8px 0">' +
        '<div class="small" style="font-weight:800;color:var(--purple,#b9a7ff)">QUINN’S REASONING — verify independently, this is the AI’s claim, not a fact</div>' +
        '<div class="small muted">' + esc(d.gate_rationale) + '</div></div>'
      : '';

    var overall = (conf.overall != null) ? Math.round(conf.overall * 100) + '%' : '—';
    var srcline = '<div class="small dim">confidence ' + esc(overall) +
      (d.source_document_id ? ' · from your uploaded document' : '') + '</div>';

    var buttons = ask
      ? '<button data-qact="affirm" data-qid="' + esc(d.id) + '" style="background:#fbbf24;border:none;color:#1a1502;font-weight:800;border-radius:16px;padding:7px 14px;font-size:12px;cursor:pointer">Confirm target &amp; fields</button>'
      : '<button data-qact="approve" data-qid="' + esc(d.id) + '"' + (sensitive.length ? ' disabled' : '') + ' style="background:var(--green,#34d399);border:none;color:var(--ongreen,#06150f);font-weight:800;border-radius:16px;padding:7px 14px;font-size:12px;cursor:pointer">✓ Approve — create the record</button>';
    buttons += ' <button data-qact="reject" data-qid="' + esc(d.id) + '" style="background:var(--surf2,#1a1d27);border:1px solid #5a1f1f;color:var(--red,#f87171);font-weight:700;border-radius:16px;padding:7px 14px;font-size:12px;cursor:pointer">Reject — save nothing</button>';

    return '<div class="qcard" id="' + cid + '" data-qcard="' + esc(d.id) + '" style="border:1px solid var(--line,#2a2d3a);border-radius:10px;padding:10px 12px;margin-bottom:9px;background:var(--surf,#12141c)">' +
      target + fieldRows + filingLine(d) + acks + reasoning + srcline +
      '<div style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap">' + buttons +
      ' <span class="small" data-qmsg="' + esc(d.id) + '"></span></div></div>';
  }

  // ── where the FILE goes when a draft is approved ─────────────────────────────────────
  // proposed_diff.file_as names the document type the server will store the file under. The folders and their plain
  // names are Document Navigator's own (window.FLDocNav, layers/document-navigator/artifact/navigator.js, over GET
  // /api/documents/vocabulary); this file keeps no second list. A draft without the field (an older server) draws no line.
  var SLUG_RE = /^[a-z0-9_-]{1,40}$/;
  var vocab = null, vocabAsk = null;
  function docNav() { var n = window.FLDocNav; return (n && typeof n.normalizeVocab === 'function' && typeof n.kindChoices === 'function') ? n : null; }
  function voc() { var n = docNav(); return n ? (vocab || n.normalizeVocab(null)) : null; }
  function diffOf(d) { var x = d && d.proposed_diff; return (x && typeof x === 'object' && !Array.isArray(x)) ? x : {}; }
  function hasFileAs(d) { return Object.prototype.hasOwnProperty.call(diffOf(d), 'file_as'); }
  function fileAsOf(d) { var k = diffOf(d).file_as; return (typeof k === 'string' && SLUG_RE.test(k)) ? k : ''; }
  function protectedDraft(d) {
    var conf = (d && d.confidence && typeof d.confidence === 'object') ? d.confidence : {};
    var probs = (conf.problems && typeof conf.problems === 'object') ? conf.problems : {};
    var det = (d && d.args && d.args.details) || {};
    if (conf.source_sensitive || conf.sensitive_link_blocked || (typeof det === 'object' && det._redacted)) return true;
    if (typeof probs.kind === 'string' && /^sensitive form/.test(probs.kind)) return true;
    var v = voc();
    return !!(v && fileAsOf(d) && docNav().isSensitive(v, fileAsOf(d)));
  }
  function filingSelect(orig, cur) {
    var n = docNav(), v = voc();
    if (!n) return '<b>' + esc(orig ? kindWords(orig) : 'where it is now') + '</b>';
    var seen = {}, groups = n.kindChoices(v, 'general').map(function (g) {
      return { label: g.label, options: g.options.filter(function (o) { return o.tier !== 'sensitive'; }) };
    }).filter(function (g) { return g.options.length; });
    groups.forEach(function (g) { g.options.forEach(function (o) { seen[o.kind] = 1; }); });
    [orig, cur].forEach(function (k) {
      if (!k || seen[k] || n.isSensitive(v, k)) return;
      // a type the shared list does not offer by name (insurance_policy, say): shown in its own folder's group
      var f = v.byId[n.folderForKind(v, k)] || {}, label = f.label || 'General';
      var g = groups.filter(function (x) { return x.label === label; })[0];
      if (!g) { g = { label: label, options: [] }; groups.unshift(g); }
      g.options.unshift({ kind: k, label: kindWords(n.typeLabel(k)) }); seen[k] = 1;
    });
    return '<select data-qfile="1" data-qfile0="' + esc(orig) + '" aria-label="Folder the file goes in" style="max-width:100%;' + IN_STYLE + '">' +
      (orig ? '' : '<option value="">— leave the file where it is —</option>') +
      groups.map(function (g) {
        return '<optgroup label="' + esc(g.label) + '">' + g.options.map(function (o) {
          return '<option value="' + esc(o.kind) + '"' + (o.kind === cur ? ' selected' : '') + '>' + esc((g.label === o.label ? o.label : g.label + ': ' + o.label) + (o.tier === 'cost' ? ' (cost, owner only)' : '')) + '</option>';
        }).join('') + '</optgroup>';
      }).join('') + '</select>';
  }
  function filingLine(d) {
    if (protectedDraft(d)) {
      return '<div class="small" data-qfilenote="1" style="margin:6px 0">🔒 This is a protected file. It belongs in <b>Sensitive Documents</b>, so no other folder is offered.</div>';
    }
    if (!hasFileAs(d)) return '';
    var k = fileAsOf(d);
    return '<div class="small" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0"><span class="dim">File goes in</span> ' +
      '<span data-qfilewrap="1">' + filingSelect(k, k) + '</span></div>';
  }
  // the folder the person changed to, or null when it was left as it was drawn
  function chosenFile(cardEl) {
    var s = cardEl && cardEl.querySelector('[data-qfile]');
    var v = s ? s.value : '';
    return (v && v !== (s.getAttribute('data-qfile0') || '')) ? v : null;
  }
  // Read the account's own folder names once, then redraw only the folder pickers inside host (a pick already made is
  // kept). A failed read keeps Document Navigator's built-in copy and is asked again next time.
  function loadFiling(host, rows) {
    if (!(rows || []).some(function (d) { return hasFileAs(d); })) return;
    if (!docNav() || vocab || !window.flApi || typeof flApi.callX !== 'function') return;
    if (!vocabAsk) {
      vocabAsk = Promise.resolve(flApi.callX('GET', '/api/documents/vocabulary')).then(function (r) {
        if (r && r.ok) vocab = docNav().normalizeVocab(r.data); else vocabAsk = null;
      }, function () { vocabAsk = null; });
    }
    vocabAsk.then(function () {
      if (!vocab) return;
      Array.prototype.forEach.call(host.querySelectorAll('[data-qfilewrap]'), function (w) {
        var s = w.querySelector('[data-qfile]');
        if (s) w.innerHTML = filingSelect(s.getAttribute('data-qfile0') || '', s.value);
      });
    });
  }
  // What happened to the file, from the approve answer -> {text, folder|null} or null (an older server says nothing).
  function filedWords(d, data, chosen) {
    if (!data || typeof data !== 'object' || !Object.prototype.hasOwnProperty.call(data, 'filed_document')) return null;
    var f = data.filed_document;
    if (f && typeof f === 'object') {
      var v = voc(), hit = null;
      if (v) hit = v.byId[f.folder] || v.folders.filter(function (x) { return x.label === f.folder; })[0] || (f.kind ? v.byId[docNav().folderForKind(v, f.kind)] : null);
      return { text: 'File moved to ' + ((hit && hit.label) || kindWords(f.folder || f.kind) || 'its folder') + '.', folder: hit ? hit.id : null };
    }
    return (fileAsOf(d) || chosen) ? { text: 'It was saved, but the file itself stayed where it was.', folder: null } : null;
  }

  function collect(cardEl) {
    var edits = { details: {} };
    var label = cardEl.querySelector('[data-qlabel]');
    if (label) edits.label = label.value;
    cardEl.querySelectorAll('[data-qfield]').forEach(function (inp) {
      edits.details[inp.getAttribute('data-qfield')] = inp.value;
    });
    var ent = cardEl.querySelector('[data-qent]');
    if (ent) edits.entity_code = ent.value || null;
    var acks = [];
    cardEl.querySelectorAll('[data-qack]').forEach(function (cb) {
      if (cb.checked) acks.push(cb.getAttribute('data-qack'));
    });
    var out = { edits: edits, acks: acks }, file = chosenFile(cardEl);
    if (file) out.file_as = file;
    return out;
  }

  // ── W4-06: the 'Confirm property / vendor' form for an intake lead draft ─────────────
  var IN_STYLE = 'background:var(--surf2,#1a1d27);border:1px solid var(--line,#2a2d3a);color:var(--txt,#e8e8ea);border-radius:7px;padding:6px 8px;font:inherit;font-size:12px';
  function intakeVal(args, k) {
    var v = args[k];
    if (v == null || typeof v === 'object') return '';
    v = String(v);
    return PLACEHOLDER_RE.test(v) ? '' : v;
  }
  function pickList(rows, kind) {
    // a server list -> [{id, name}]: a property is named by its address, a vendor record by its label
    return (Array.isArray(rows) ? rows : []).filter(function (r) { return r && r.id != null; }).map(function (r) {
      var name = kind === 'vendor_id' ? (r.label || r.name) : (r.address || r.name);
      return { id: String(r.id), name: typeof name === 'string' && name.trim() ? name.trim() : 'A record with no name' };
    });
  }
  function targetSelect(cid, k, list, cur) {
    var noun = k === 'vendor_id' ? 'vendor' : 'property';
    var rows = pickList(list, k);
    var h = '<select id="' + cid + '_' + k + '" data-qitarget="' + esc(k) + '" style="' + IN_STYLE + '">' +
      '<option value="">— no ' + noun + ' —</option>';
    var seen = false;
    rows.forEach(function (r) {
      if (r.id === cur) seen = true;
      h += '<option value="' + esc(r.id) + '"' + (r.id === cur ? ' selected' : '') + '>' + esc(r.name) + '</option>';
    });
    // the draft's own pick stays an option when the list is not loaded (or does not hold it), so an untouched
    // form never sends a change the person did not make
    if (cur && !seen) h += '<option value="' + esc(cur) + '" selected>The ' + noun + ' Quinn matched</option>';
    h += '</select>';
    if (list === undefined) h += ' <span class="small dim">Loading your ' + noun + ' list…</span>';
    else if (list === null) h += ' <span class="small dim">Your ' + noun + ' list could not be read; only the current pick is shown.</span>';
    else if (!rows.length) h += ' <span class="small dim">No ' + noun + ' records you can see yet.</span>';
    return h;
  }
  function plainInput(cid, k, v) {
    var id = cid + '_' + k;
    if (k === 'notes') {
      return '<textarea id="' + id + '" data-qifield="notes" rows="4" style="' + IN_STYLE + '">' + esc(v) + '</textarea>';
    }
    if (k === 'kind') {
      var h = '<select id="' + id + '" data-qifield="kind" style="' + IN_STYLE + '"><option value="">— pick one —</option>';
      var list = COMPLIANCE_KINDS.slice();
      if (v && list.indexOf(v) < 0) list.push(v);
      list.forEach(function (x) { h += '<option value="' + esc(x) + '"' + (x === v ? ' selected' : '') + '>' + esc(kindWords(x)) + '</option>'; });
      return h + '</select>';
    }
    var type = DATE_KEYS[k] ? 'date' : 'text';
    return '<input id="' + id + '" type="' + type + '" data-qifield="' + esc(k) + '"' + (MONEY_KEYS[k] ? ' inputmode="decimal"' : '') +
      ' value="' + esc(v) + '" style="' + IN_STYLE + '">';
  }
  // refreshTargets(formEl, {properties, vendors}): redraw only the property / vendor pickers of one intake form (the
  // [data-qintake] element intakeCard drew) once the pick lists arrive, keeping each picker's current choice. A host
  // that skips a full redraw because something was typed (the approval inbox) uses it, so the form never stays on
  // "Loading your property list…" and nothing typed elsewhere is lost (W4-INT RB-1 / RC-6).
  function refreshTargets(formEl, lists) {
    if (!formEl || !lists || typeof formEl.querySelectorAll !== 'function') return;
    var cid = formEl.id || '';
    Array.prototype.forEach.call(formEl.querySelectorAll('[data-qitarget]'), function (sel) {
      var k = sel.getAttribute('data-qitarget');
      if (k !== 'property_id' && k !== 'vendor_id') return;
      var wrap = sel.parentNode;
      if (!wrap) return;
      wrap.innerHTML = targetSelect(cid, k, k === 'vendor_id' ? lists.vendors : lists.properties, sel.value || '');
    });
  }
  // d = the /api/ai/pending row; opts = {entities, properties, vendors} (a list undefined = still loading, null = it
  // could not be read)
  function intakeCard(d, opts) {
    opts = opts || {};
    var spec = isIntake(d) ? INTAKE[d.tool] : null;
    if (!spec) return '';
    var args = (d.args && typeof d.args === 'object') ? d.args : {};
    var conf = (d.confidence && typeof d.confidence === 'object') ? d.confidence : {};
    var problems = (conf.problems && typeof conf.problems === 'object' && !Array.isArray(conf.problems)) ? conf.problems : {};
    var diff = (d.proposed_diff && typeof d.proposed_diff === 'object') ? d.proposed_diff : {};
    var lead = ownStr(LEAD_NAME, diff.area_lead) || ownStr(LEAD_NAME, conf.area_lead) || 'its lead';
    var cid = 'qi_' + String(d.id).replace(/[^A-Za-z0-9_-]/g, '');
    var fieldKeys = {}; spec.targets.concat(spec.plain).forEach(function (k) { fieldKeys[k] = 1; });
    fieldKeys.property = 1; fieldKeys.vendor = 1;
    function flag(k) {
      var p = problems[k] || (k === 'property_id' ? problems.property : (k === 'vendor_id' ? problems.vendor : null));
      return (typeof p === 'string' && p) ? ' <span style="color:var(--red,#f87171);font-weight:700">✖ ' + esc(p) + '</span>' : '';
    }
    var rows = '<div style="display:grid;grid-template-columns:130px 1fr;gap:6px 10px;align-items:center;margin:6px 0">';
    spec.targets.forEach(function (k) {
      rows += '<span class="small dim">' + esc(FIELD_LABEL[k]) + flag(k) + '</span><span>' +
        targetSelect(cid, k, k === 'vendor_id' ? opts.vendors : opts.properties, typeof args[k] === 'string' ? args[k] : '') + '</span>';
    });
    rows += '<span class="small dim">Company</span><span>' + entitySelect(cid + '_ent', withEntity(opts.entities, args.entity_code), args.entity_code || '') + '</span>';
    spec.plain.forEach(function (k) {
      var p = problems[k];
      rows += '<span class="small dim">' + esc(FIELD_LABEL[k] || kindWords(k)) + flag(k) + '</span><span>' + plainInput(cid, k, intakeVal(args, k)) +
        // a field the server flagged is sent only when the person changes it or says they checked it as it is
        (typeof p === 'string' && p ? ' <label class="small" style="display:inline-flex;gap:5px;align-items:center"><input type="checkbox" data-qicheck="' + esc(k) + '"> I checked this as it is</label>' : '') +
        '</span>';
    });
    rows += '</div>';
    var general = Object.keys(problems).filter(function (k) { return !fieldKeys[k] && typeof problems[k] === 'string'; });
    var generalHtml = general.length ? '<div class="small" style="color:var(--yellow,#fbbf24);margin:4px 0">' + general.map(function (k) { return esc(problems[k]); }).join('<br>') + '</div>' : '';
    var dv = (conf.document_values && typeof conf.document_values === 'object' && !Array.isArray(conf.document_values)) ? conf.document_values : {};
    var dvKeys = Object.keys(dv).filter(function (k) { return dv[k] != null && typeof dv[k] !== 'object'; }).slice(0, 40);
    var dvHtml = dvKeys.length ? '<div class="small dim" style="margin:4px 0">What the document says (check it yourself): ' +
      dvKeys.map(function (k) { return esc(kindWords(k) + ': ' + dv[k]); }).join(' · ') + '</div>' : '';
    var reasoning = d.gate_rationale
      ? '<div style="margin:6px 0;padding:7px 10px;border-left:3px solid var(--purpleln,#5b4b8a);background:rgba(139,127,240,.07);border-radius:0 8px 8px 0">' +
        '<div class="small" style="font-weight:800;color:var(--purple,#b9a7ff)">QUINN’S REASONING — verify independently, this is the AI’s claim, not a fact</div>' +
        '<div class="small muted">' + esc(d.gate_rationale) + '</div></div>'
      : '';
    var head = '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0 8px">' +
      '<span style="font-weight:800;font-size:12px;letter-spacing:.4px;color:var(--yellow,#fbbf24)">❓ CONFIRM PROPERTY / VENDOR</span>' +
      '<span class="small">' + esc('Quinn filed a ' + spec.noun + ' draft for ' + lead + ' from a dropped document.') + '</span></div>';
    var note = '<div class="small dim">Nothing is saved until you confirm here and then approve it.' +
      (d.tool === 'propose_intake_payable' ? ' A bill from a document is always saved unpaid.' : '') + '</div>';
    return '<div class="qcard" id="' + cid + '" data-qintake="' + esc(d.id) + '" style="border:1px solid var(--line,#2a2d3a);border-radius:10px;padding:10px 12px;margin-bottom:9px;background:var(--surf,#12141c)">' +
      head + generalHtml + rows + filingLine(d) + dvHtml + reasoning + note +
      '<div style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap">' +
      '<button type="button" data-qact="affirm" data-qid="' + esc(d.id) + '" style="background:#fbbf24;border:none;color:#1a1502;font-weight:800;border-radius:16px;padding:7px 14px;font-size:12px;cursor:pointer">Confirm property / vendor</button>' +
      ' <button type="button" data-qact="reject" data-qid="' + esc(d.id) + '" style="background:var(--surf2,#1a1d27);border:1px solid #5a1f1f;color:var(--red,#f87171);font-weight:700;border-radius:16px;padding:7px 14px;font-size:12px;cursor:pointer">Reject — save nothing</button>' +
      ' <span class="small" data-qmsg="' + esc(d.id) + '"></span></div></div>';
  }
  function withEntity(entities, code) {
    var list = Array.isArray(entities) ? entities.slice() : [];
    if (typeof code === 'string' && code && !list.some(function (e) { return e && e.code === code; })) list.push({ code: code, name: 'The company on the draft' });
    return list;
  }
  // -> {edits} for POST /api/ai/pending/{id}/affirm: only what the person changed (or ticked as checked)
  function collectIntake(cardEl, d) {
    var spec = isIntake(d) ? INTAKE[d.tool] : null;
    var edits = {};
    if (!spec || !cardEl) return { edits: edits };
    var args = (d.args && typeof d.args === 'object') ? d.args : {};
    cardEl.querySelectorAll('[data-qitarget]').forEach(function (sel) {
      var k = sel.getAttribute('data-qitarget');
      if (spec.targets.indexOf(k) < 0) return;
      var cur = typeof args[k] === 'string' ? args[k] : '';
      if (sel.value !== cur) edits[k] = sel.value || null;
    });
    var ent = cardEl.querySelector('[data-qent]');
    if (ent && (ent.value || '') !== (args.entity_code || '')) edits.entity_code = ent.value || null;
    var checked = {};
    cardEl.querySelectorAll('[data-qicheck]').forEach(function (cb) { if (cb.checked) checked[cb.getAttribute('data-qicheck')] = 1; });
    cardEl.querySelectorAll('[data-qifield]').forEach(function (inp) {
      var k = inp.getAttribute('data-qifield');
      if (spec.plain.indexOf(k) < 0) return;
      var typed = String(inp.value == null ? '' : inp.value).replace(/\r\n?/g, '\n');
      var orig = intakeVal(args, k).replace(/\r\n?/g, '\n');
      // the HTML parser drops one line break right after <textarea>: that difference is not the person's
      var same = typed === orig || (orig.charAt(0) === '\n' && typed === orig.slice(1));
      if (same && !checked[k]) return;
      if (same) typed = orig;
      if (k !== 'notes') typed = typed.trim();
      if (typed === '') { edits[k] = null; return; }
      if (MONEY_KEYS[k]) {
        var n = Number(typed.replace(/[$,]/g, ''));
        edits[k] = (/^\$?[\d,]+(\.\d+)?$/.test(typed) && isFinite(n)) ? n : typed;   // the server refuses what it cannot read
        return;
      }
      edits[k] = typed;
    });
    var out = { edits: edits }, file = chosenFile(cardEl);
    if (file) out.file_as = file;
    return out;
  }

  // file_as goes along only when the person changed the folder
  function withFile(body, got) { if (got && got.file_as) body.file_as = got.file_as; return body; }

  function statusText(r, fallback) {
    if (!r) return fallback;
    if (r.status === 403) return (r.data && r.data.detail) || 'not allowed (owner/hire gate)';
    if (r.status === 415) return (r.data && r.data.detail) || "this file type can't be read yet";
    if (r.status === 409) return 'this draft was already decided — reload the queue';
    if (r.status === 422) return (r.data && r.data.detail) || 'validation failed — fix the flagged fields';
    if (r.status === 502 || r.status === 503) return (r.data && r.data.detail) || 'the document reader is unavailable';
    if (r.status === 0) return 'unreachable — check your session and retry';
    return fallback;
  }

  // ── opening a zip in the browser, so a large one never has to pass through the server whole ──
  // zipEntries(blob) reads only the zip's own table of contents; each paper is unpacked when its turn comes.
  // Nothing inside runs. A locked, damaged or oversize entry is named, never skipped without a word.
  var PAPER_MAX = 25 * 1024 * 1024, ZIP_MAX = 200 * 1024 * 1024, ENTRIES_MAX = 5000, ZIP_DEPTH = 3;
  var TYPES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    tif: 'image/tiff', tiff: 'image/tiff', bmp: 'image/bmp', heic: 'image/heic', txt: 'text/plain', csv: 'text/csv',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  function isZip(f) { return /\.zip$/i.test(f.name || ''); }
  function leaf(path) { return String(path).replace(/\\/g, '/').split('/').pop(); }
  function litter(path) { return /(^|\/)(__MACOSX\/|\.|thumbs\.db$|desktop\.ini$|~\$)/i.test(String(path).replace(/\\/g, '/')); }
  function view(blob) { return blob.arrayBuffer().then(function (b) { return new DataView(b); }); }

  function zipEntries(blob) {
    var from = Math.max(0, blob.size - 65557);
    return view(blob.slice(from)).then(function (v) {
      var i = v.byteLength - 22;
      while (i >= 0 && v.getUint32(i, true) !== 0x06054b50) i--;
      if (i < 0) throw new Error('this zip is damaged, or is not a zip');
      var count = v.getUint16(i + 10, true), size = v.getUint32(i + 12, true), at = v.getUint32(i + 16, true);
      if (count === 0xffff || size === 0xffffffff || at === 0xffffffff || count > ENTRIES_MAX) {
        throw new Error('this zip is too big to open here, split it into smaller ones');
      }
      return view(blob.slice(at, at + size)).then(function (d) {
        var out = [], p = 0;
        for (var k = 0; k < count; k++) {
          if (p + 46 > d.byteLength || d.getUint32(p, true) !== 0x02014b50) throw new Error('this zip is damaged');
          var nl = d.getUint16(p + 28, true), xl = d.getUint16(p + 30, true), cl = d.getUint16(p + 32, true);
          if (p + 46 + nl > d.byteLength) throw new Error('this zip is damaged');
          var raw = new Uint8Array(d.buffer, d.byteOffset + p + 46, nl), name;
          try { name = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch (e) { name = new TextDecoder('windows-1252').decode(raw); }
          if (!/[\/\\]$/.test(name) && !litter(name)) {
            out.push({ path: name, locked: !!(d.getUint16(p + 8, true) & 1), method: d.getUint16(p + 10, true),
              packed: d.getUint32(p + 20, true), size: d.getUint32(p + 24, true), at: d.getUint32(p + 42, true) });
          }
          p += 46 + nl + xl + cl;
        }
        return out;
      });
    });
  }

  function unpack(blob, e, most) {
    if (e.locked) return Promise.reject(new Error('it is locked with a password'));
    if (e.size > most) return Promise.reject(new Error('it is over ' + Math.round(most / 1048576) + ' MB'));
    if (e.method !== 0 && e.method !== 8) return Promise.reject(new Error('it is packed in a way this page cannot open'));
    return view(blob.slice(e.at, e.at + 30)).then(function (h) {
      if (h.byteLength < 30 || h.getUint32(0, true) !== 0x04034b50) throw new Error('this zip is damaged');
      var start = e.at + 30 + h.getUint16(26, true) + h.getUint16(28, true), part = blob.slice(start, start + e.packed);
      var type = TYPES[(/\.([a-z0-9]+)$/i.exec(e.path) || ['', ''])[1].toLowerCase()] || 'application/octet-stream';
      if (e.method === 0) return new File([part], leaf(e.path), { type: type });
      if (typeof DecompressionStream !== 'function') throw new Error('this browser cannot open zips, unzip it first');
      var rd = part.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(), got = [], sum = 0;
      return (function next() {
        return rd.read().then(function (x) {
          if (x.done) {
            if (sum !== e.size) throw new Error('it is damaged');
            return new File(got, leaf(e.path), { type: type });
          }
          sum += x.value.length;                    // counted as it grows: the zip's own size claim is not trusted
          if (sum > e.size || sum > most) { rd.cancel(); throw new Error('it is damaged'); }
          got.push(x.value);
          return next();
        });
      })();
    });
  }

  // Files, folders and zips in, one job per paper out: {name, from, get() -> Promise<File>} or {name, from, bad: why}
  function papers(list) {
    var out = [];
    function add(file, from, depth) {
      if (!isZip(file)) { out.push({ name: file.name, from: from, get: function () { return Promise.resolve(file); } }); return Promise.resolve(); }
      var here = (from ? from + ' / ' : '') + file.name;
      if (depth >= ZIP_DEPTH) { out.push({ name: file.name, from: from, bad: 'too many zips inside zips, unzip it first' }); return Promise.resolve(); }
      return Promise.resolve(file).then(zipEntries).then(function (es) {
        if (!es.length) out.push({ name: file.name, from: from, bad: 'nothing is in this zip' });
        return es.reduce(function (wait, e) {
          return wait.then(function () {
            if (/\.zip$/i.test(e.path)) {
              return unpack(file, e, ZIP_MAX).then(function (z) { return add(z, here, depth + 1); }, function (x) { out.push({ name: leaf(e.path), from: here, bad: x.message }); });
            }
            out.push({ name: leaf(e.path), from: here, get: function () { return unpack(file, e, PAPER_MAX); } });
          });
        }, Promise.resolve());
      }).catch(function (x) { out.push({ name: file.name, from: from, bad: x.message }); });
    }
    return list.reduce(function (wait, f) { return wait.then(function () { return add(f, '', 0); }); }, Promise.resolve()).then(function () { return out; });
  }

  // What was dropped, folders opened. The browser empties a drop as soon as the event ends, so entries are taken first.
  function dropped(dt) {
    var plain = Array.prototype.slice.call(dt.files || []);
    var es = Array.prototype.slice.call(dt.items || []).map(function (i) { return i.webkitGetAsEntry ? i.webkitGetAsEntry() : null; }).filter(Boolean);
    if (!es.some(function (e) { return e.isDirectory; })) return Promise.resolve(plain);
    var out = [];
    function walk(e) {
      if (litter(e.fullPath || e.name)) return Promise.resolve();
      if (e.isFile) return new Promise(function (go) { e.file(function (f) { out.push(f); go(); }, function () { out.push({ name: e.name, lost: true }); go(); }); });
      var rd = e.createReader();
      return (function more() {                     // a folder answers at most 100 names at a time
        return new Promise(function (go) { rd.readEntries(go, function () { out.push({ name: e.name, lost: true }); go([]); }); }).then(function (got) {
          if (!got.length) return;
          return got.reduce(function (w, x) { return w.then(function () { return walk(x); }); }, Promise.resolve()).then(more);
        });
      })();
    }
    return es.reduce(function (w, e) { return w.then(function () { return walk(e); }); }, Promise.resolve()).then(function () { return out; });
  }

  // The one drop box, the same everywhere: big, at the top, and it says what it takes and what happens next.
  function dropHtml() {
    return '<div id="q_drop" class="dropbig"><span class="dropbig-ic" aria-hidden="true">⬆</span><div class="dropbig-tx"><b>Drop any paper or photo here</b>' +
      '<span>Deeds, loans, leases, COIs, invoices, permits, tax statements, bank statements, IDs. One file, a whole folder or a zip.</span><span>Quinn reads PDFs, photos, scans, Word, Excel and plain text files, and suggests where each one goes. Nothing is filed until you approve it. Then you can ask TARS about it.</span></div>' +
      '<button type="button" class="dropbig-go">Choose files</button><input type="file" id="q_file" aria-label="Choose files for Quinn" multiple style="display:none"></div>';
  }

  // opts.boxOnly: the drop box alone, for the board and its tiles; what Quinn read is approved on Document Navigator
  // (opts.onReview opens it, opts.onRead hears that a batch is finished).
  function mount(host, opts) {
    opts = opts || {};
    if (!window.flApi || !flApi.authed() || !window.flQuinn) { host.innerHTML = ''; return; }
    var state = { hired: null, entities: opts.entities || [], drafts: [] };

    function msgFor(id, html) {
      var el = host.querySelector('[data-qmsg="' + id + '"]');
      if (el) el.innerHTML = html;
    }

    function render() {
      if (opts.boxOnly && state.hired !== null) {
        host.innerHTML = state.hired ? dropHtml() + '<div class="small" id="q_dropmsg" role="status"></div><button type="button" class="dropbig-go" id="q_review" hidden>Review and approve</button>'
          : '<div class="dropbig off"><div class="dropbig-tx"><b>Quinn reads and files your papers</b><span>Hire Quinn to drop papers here.</span></div><button type="button" class="dropbig-go" id="q_review">Open Document Navigator</button></div>';
        host.querySelector('#q_review').addEventListener('click', function () { if (opts.onReview) opts.onReview(); });
        if (state.hired) wireDrop();
        return;
      }
      if (state.hired === false) {
        host.innerHTML =
          '<div class="section-label">🤖 QUINN — AUTO-FILE (not hired)</div>' +
          '<div class="small muted" style="margin-bottom:8px">Hire Quinn and dropped documents become proposed records — Quinn reads, proposes, <b>you approve every write</b>. Nothing saves on its own.</div>' +
          '<button id="q_hire" style="background:var(--purplebg,#1c1830);border:1px solid var(--purpleln,#5b4b8a);color:var(--purple,#b9a7ff);font-weight:800;border-radius:16px;padding:7px 14px;font-size:12px;cursor:pointer">Hire Quinn (Tenant-Owner only)</button>' +
          '<span class="small" id="q_hiremsg" style="margin-left:8px"></span>';
        var hb = host.querySelector('#q_hire');
        if (hb) hb.addEventListener('click', function () {
          flQuinn.hire('quinn', true).then(function (r) {
            if (r && r.ok) { state.hired = true; render(); loadQueue(); }
            else document.getElementById('q_hiremsg').innerHTML =
              '<span class="err">' + esc(statusText(r, 'hire failed')) + '</span>';
          });
        });
        return;
      }
      if (state.hired !== true) { host.innerHTML = '<div class="small dim">Checking Quinn…</div>'; return; }

      host.innerHTML =
        '<div class="section-label">🤖 QUINN — DROP TO AUTO-FILE <span class="small dim" style="font-weight:400">(Quinn suggests · you approve · every step is logged)</span></div>' +
        dropHtml() +
        '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px">' +
        '<span class="small dim">file as</span>' + kindSelect('q_kind', '', true) +
        '<span class="small dim">entity</span>' + entitySelect('q_ent', state.entities, '') +
        '</div>' +
        '<div class="small" id="q_dropmsg" style="min-height:15px;margin:6px 0"></div>' +
        '<div id="q_queue"></div><div id="q_links"></div>' +
        '<div class="small dim" style="margin-top:4px"><button id="q_pause" style="background:none;border:none;color:var(--dim,#8a8a93);font-size:11px;cursor:pointer;text-decoration:underline">Pause Quinn (owner) — cancels open drafts</button></div>';

      wireDrop();
      host.querySelector('#q_pause').addEventListener('click', function () {
        if (!window.confirm('Pause Quinn? Open drafts are cancelled (nothing was ever saved without approval).')) return;
        flQuinn.hire('quinn', false).then(function (r) {
          if (r && r.ok) { state.hired = false; render(); }
        });
      });
      state.linksBox = null;                    // the box was redrawn, so the link drafts are mounted again when needed
      renderQueue();
      showLinks(false);
    }

    function wireDrop() {
      var drop = host.querySelector('#q_drop'), file = host.querySelector('#q_file');
      drop.addEventListener('click', function (e) { if (e.target !== file) file.click(); });
      drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('hot'); });
      drop.addEventListener('dragleave', function () { drop.classList.remove('hot'); });
      drop.addEventListener('drop', function (e) {
        e.preventDefault(); drop.classList.remove('hot');
        if (e.dataTransfer) dropped(e.dataTransfer).then(intakeAll);
      });
      file.addEventListener('change', function () { if (file.files.length) intakeAll(file.files); file.value = ''; });
    }

    // A document that belongs on something you already have (a closing statement on its property) becomes a link draft.
    // The approval inbox's own card is mounted here for those, so it can be finished without leaving the page. Without
    // shared/fl-approvals.js on the page they are only counted, as before.
    function linksHere() { return !!(window.flApprovals && typeof flApprovals.mount === 'function'); }
    function showLinks(again) {
      var el = host.querySelector('#q_links');
      if (!el || !linksHere()) return;
      if (state.linksBox) { if (again) state.linksBox.reload(); return; }
      if (!state.links) return;
      state.linksBox = flApprovals.mount(el, { tools: ['propose_document_link'], embedded: true, entities: state.entities,
        onOpenFolder: opts.onOpenFolder,
        onChange: function () { loadQueue(true); if (opts.onCommit) opts.onCommit(null); } });
    }

    function renderQueue() {
      var q = host.querySelector('#q_queue');
      if (!q) return;
      var open = state.drafts.filter(function (d) {
        return d.status === 'pending' || d.status === 'needs_input';
      });
      var intakeOpen = (state.intake || []);
      var n = state.elsewhere || 0;
      var lists = { entities: state.entities, properties: state.properties, vendors: state.vendors };
      // W4-06: a lead draft from a dropped document waits here for its property / vendor; once confirmed it is the
      // lead's own draft and is approved in the approval inbox, so it shows as one line pointing there
      var intakeHtml = intakeOpen.map(function (d) {
        if (d.status === 'needs_input') return intakeCard(d, lists);
        var spec = INTAKE[d.tool];
        var diff = (d.proposed_diff && typeof d.proposed_diff === 'object') ? d.proposed_diff : {};
        var lead = ownStr(LEAD_NAME, diff.area_lead) || 'its lead';
        return '<div class="small" data-qpointer="' + esc(d.id) + '" style="margin:4px 0">' +
          esc('Quinn filed a ' + spec.noun + ' draft for ' + lead + ' - review it in the approval inbox.') +
          ' <button class="xref" type="button" data-qopen="employees">Open Employees</button></div>';
      }).join('');
      q.innerHTML = ((open.length || intakeOpen.length)
        ? open.map(function (d) { return card(d, state.entities); }).join('') + intakeHtml
        : (state.links && linksHere() ? '' : '<div class="small dim">No open proposals. Drop a document above.</div>')) +
        (n ? '<div class="small dim" data-qelsewhere="1" style="margin-top:6px">' + esc(n + (n === 1 ? ' other draft waits' : ' other drafts wait') +
          ' on the Employees screen.') + ' <button class="xref" type="button" data-qopen="employees">Open Employees</button></div>' : '');
      wireCards(q);
      loadFiling(q, open.concat(intakeOpen));
      var eb = q.querySelector('[data-qelsewhere] [data-qopen]');
      if (eb) eb.addEventListener('click', function () { flOpen('employees'); });
      q.querySelectorAll('[data-qpointer] [data-qopen]').forEach(function (b) {
        b.addEventListener('click', function () { flOpen('employees'); });
      });
    }

    function intakeRow(id) {
      var all = state.intake || [];
      for (var i = 0; i < all.length; i++) if (String(all[i].id) === String(id)) return all[i];
      return null;
    }

    function wireCards(q) {
      q.querySelectorAll('[data-qack]').forEach(function (cb) {
        cb.addEventListener('change', function () {
          var cardEl = cb.closest('[data-qcard]');
          var all = cardEl.querySelectorAll('[data-qack]');
          var checked = cardEl.querySelectorAll('[data-qack]:checked');
          var btn = cardEl.querySelector('[data-qact="approve"]');
          if (btn) btn.disabled = all.length !== checked.length;
        });
      });
      q.querySelectorAll('[data-qact]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = btn.getAttribute('data-qid');
          var act = btn.getAttribute('data-qact');
          var inEl = btn.closest('[data-qintake]');
          if (inEl) { intakeAct(btn, inEl, id, act); return; }
          var cardEl = btn.closest('[data-qcard]');
          var got = collect(cardEl);
          btn.disabled = true;
          msgFor(id, '<span class="dim">working…</span>');
          if (act === 'approve') {
            flQuinn.approve(id, withFile({ edits: got.edits, acks: got.acks }, got)).then(function (r) {
              if (r && r.ok) {
                var row = state.drafts.filter(function (x) { return String(x.id) === String(id); })[0];
                var fw = filedWords(row, r.data, got.file_as);
                var kind = (r.data && r.data.record && r.data.record.kind) || '';
                cardEl.innerHTML = '<div class="small" style="color:var(--green,#34d399);font-weight:700">✓ Filed — record created and audit-logged. ' +
                  (ownStr(KIND_TILE, kind) ? '<button class="xref" type="button" data-qopen="' + esc(KIND_TILE[kind]) + '">Open ' + esc(labelOf(kind)) + '</button>' : '') +
                  (fw ? '<div data-qfiled="1">' + esc(fw.text) + (fw.folder && typeof opts.onOpenFolder === 'function' ? ' <button class="xref" type="button" data-qfolder="' + esc(fw.folder) + '">Open the folder</button>' : '') + '</div>' : '') + '</div>';
                var fb = cardEl.querySelector('[data-qfolder]');
                if (fb) fb.addEventListener('click', function () { opts.onOpenFolder(fb.getAttribute('data-qfolder')); });
                var ob = cardEl.querySelector('[data-qopen]');
                if (ob) ob.addEventListener('click', function () { flOpen(ob.getAttribute('data-qopen')); });
                if (opts.onCommit) opts.onCommit(r.data);
              } else { btn.disabled = false; msgFor(id, '<span class="err">' + esc(statusText(r, 'approve failed')) + '</span>'); }
            });
          } else if (act === 'reject') {
            flQuinn.reject(id).then(function (r) {
              if (r && r.ok) { cardEl.innerHTML = '<div class="small dim">✕ Rejected — nothing was saved.</div>'; }
              else { btn.disabled = false; msgFor(id, '<span class="err">' + esc(statusText(r, 'reject failed')) + '</span>'); }
            });
          } else if (act === 'affirm') {
            var kindSel = cardEl.querySelector('[data-qkindsel]');
            flQuinn.affirm(id, withFile({
              kind: kindSel ? kindSel.value : null,
              entity_code: got.edits.entity_code,
              edits: got.edits
            }, got)).then(function (r) {
              if (r && r.ok) { loadQueue(); }
              else { btn.disabled = false; msgFor(id, '<span class="err">' + esc(statusText(r, 'confirm failed')) + '</span>'); }
            });
          }
        });
      });
    }

    // W4-06: confirm (affirm) or reject an intake lead draft. Affirm sends only what the person changed; the server
    // re-runs the lead's own checks as this person and answers in its own words.
    function intakeAct(btn, inEl, id, act) {
      var d = intakeRow(id);
      if (!d) return;
      if (act === 'reject' && !window.confirm('Reject this draft? Nothing is saved, and this cannot be undone.')) return;
      btn.disabled = true;
      msgFor(id, '<span class="dim">working…</span>');
      var got = act === 'affirm' ? collectIntake(inEl, d) : null;
      var p = got ? flQuinn.affirm(id, withFile({ edits: got.edits }, got))
        : (act === 'reject' ? flQuinn.reject(id) : null);
      if (!p) { btn.disabled = false; return; }
      Promise.resolve(p).then(function (r) {
        if (r && r.ok) {
          if (act === 'reject') { inEl.innerHTML = '<div class="small dim">✕ Rejected — nothing was saved.</div>'; return; }
          loadQueue();
        } else {
          btn.disabled = false;
          msgFor(id, '<span class="err">' + esc(statusText(r, act === 'affirm' ? 'confirm failed' : 'reject failed')) + '</span>');
        }
      }, function () { btn.disabled = false; msgFor(id, '<span class="err">' + esc(statusText(null, 'unreachable — check your session and retry')) + '</span>'); });
    }

    // The property and vendor pick lists, read once when an intake draft needs them (a failed read stays null and
    // the form says so; the draft's own pick is still shown).
    function loadLists() {
      if (state.listsAsked || !window.flApi || typeof flApi.callX !== 'function') return;
      state.listsAsked = true;
      var get = function (path) {
        return Promise.resolve(flApi.callX('GET', path)).then(function (r) {
          return (r && r.ok && Array.isArray(r.data)) ? r.data : null;
        }, function () { return null; });
      };
      Promise.all([get('/api/properties'), get('/api/admin-records?kind=vendor')]).then(function (out) {
        state.properties = out[0]; state.vendors = out[1];
        renderQueue();
      });
    }

    // One or many files. Two are read at a time; every file keeps its own line, so nothing dropped is ever lost
    // without a word. A refusal for going too fast (429) waits and tries again before it is reported.
    var READING = 2, WAITS = [15000, 45000], ASK_AT = 50, SHOWN = 60;
    function left(box) { return box.busy + box.waiting.length; }
    function intakeAll(list) {
      list = Array.prototype.slice.call(list || []);
      if (!list.length) return Promise.resolve();
      var dm = host.querySelector('#q_dropmsg');
      var kind = (host.querySelector('#q_kind') || {}).value || null, ent = (host.querySelector('#q_ent') || {}).value || null;
      if (dm && !(state.drop && left(state.drop))) dm.innerHTML = '<span class="dim">Opening what you dropped…</span>';
      var lost = list.filter(function (f) { return f.lost; });
      return papers(list.filter(function (f) { return !f.lost; })).then(function (all) {
        lost.forEach(function (f) { all.push({ name: f.name, from: '', bad: 'this computer would not let the page read it' }); });
        var n = all.filter(function (x) { return !x.bad; }).length;
        if (n > ASK_AT && !window.confirm('Quinn will read ' + n + ' papers. Each one uses some of your AI credit. Go ahead?')) {
          if (dm && !(state.drop && left(state.drop))) dm.innerHTML = '<span class="dim">Nothing was saved or read.</span>';
          return;
        }
        var box = state.drop = state.drop || { lines: [], waiting: [], busy: 0 };
        if (!left(box)) box.lines = [];                               // a finished batch makes room for the next
        all.forEach(function (x) {
          var line = { name: x.name, from: x.from, say: x.bad ? 'not saved (' + x.bad + ')' : 'waiting', tone: x.bad ? 'err' : 'wait' };
          box.lines.push(line);
          if (!x.bad) box.waiting.push({ get: x.get, from: x.from, line: line, kind: kind, ent: ent });
        });
        drawDrop();
        nextFile();
      });
    }
    function nextFile() {
      var box = state.drop;
      while (box.busy < READING && box.waiting.length) {
        box.busy++;
        intakeOne(box.waiting.shift()).then(done, done);
      }
      function done() {
        box.busy--; box.since = (box.since || 0) + 1;
        drawDrop();
        if (!left(box) || box.since >= 10) { box.since = 0; loadQueue(); }   // not once per paper in a large drop
        nextFile();
      }
    }
    // leaving the page would drop what is still waiting, so the browser asks first
    window.addEventListener('beforeunload', function (e) { if (state.drop && left(state.drop)) { e.preventDefault(); e.returnValue = ''; } });
    function drawDrop() {
      var dm = host.querySelector('#q_dropmsg'), box = state.drop;
      if (!dm || !box) return;
      var rv = opts.boxOnly && host.querySelector('#q_review');
      if (rv) rv.hidden = !box.lines.some(function (l) { return l.tone === 'ok' || l.tone === 'warn'; });
      var togo = left(box), n = box.lines.length, count = { ok: 0, warn: 0, err: 0 };
      box.lines.forEach(function (l) { if (count[l.tone] !== undefined) count[l.tone]++; });
      // a large drop shows what needs eyes: trouble first, then what is being read, then the rest up to a page's worth
      var rank = { err: 0, dim: 1, warn: 2, ok: 3, wait: 4 };
      var show = n <= SHOWN ? box.lines : box.lines.slice().sort(function (a, b) { return rank[a.tone] - rank[b.tone]; }).slice(0, SHOWN);
      dm.innerHTML = (n > 1 ? '<div style="font-weight:700">' + (togo ? (n - togo) + ' of ' + n + ' papers done' : 'All ' + n + ' papers handled') +
          ': ' + count.ok + ' ready, ' + count.warn + ' need your call, ' + count.err + ' with a problem' +
          (box.waiting.length ? ' <button type="button" id="q_stop" class="btn" style="font-size:11px">Stop after these</button>' : '') + '</div>' +
          (togo ? '<div class="dim">Keep this page open until it finishes.</div>' : '') : '') +
        show.map(function (l) {
          return '<div class="' + (l.tone === 'warn' ? '' : l.tone === 'wait' ? 'dim' : l.tone) + '"' + (l.tone === 'warn' ? ' style="color:var(--yellow,#fbbf24)"' : '') + '>' +
            esc(l.name) + (l.from ? ' <span class="dim">(' + esc(l.from) + ')</span>' : '') + ': ' + esc(l.say) + '</div>';
        }).join('') + (n > show.length ? '<div class="dim">and ' + (n - show.length) + ' more</div>' : '');
      var stop = dm.querySelector('#q_stop');
      if (stop) stop.addEventListener('click', function () {
        box.waiting.splice(0).forEach(function (job) { job.line.say = 'stopped, not saved. Drop it again when you are ready'; job.line.tone = 'err'; });
        drawDrop();
      });
    }
    function intakeOne(job) {
      function say(words, tone) { job.line.say = words; job.line.tone = tone; drawDrop(); }
      say('uploading…', 'dim');
      return job.get().then(function (f) {
        return flDocuments.upload(f, { kind: 'quinn_intake', notes: ('via Quinn drop box' + (job.from ? ', from ' + job.from : '')).slice(0, 300) });
      }, function (x) { return { ok: false, data: { detail: x && x.message || 'it could not be opened' } }; }).then(function (up) {
        if (!up || !up.ok || !up.data || !up.data.id) {
          var why = up && up.data && up.data.detail;
          say('not saved' + (typeof why === 'string' ? ' (' + why + ')' : up && up.status ? ' (' + up.status + ')' : ''), 'err');
          return;
        }
        say('Quinn is reading it…', 'dim');
        return read(up.data.id, 0);
      }).catch(function () { say('something went wrong, try this one again', 'err'); });
      function read(id, tries) {
        return Promise.resolve(flQuinn.intake(id, job.kind, job.ent)).then(function (r) {
          if (r && r.ok) {
            if (r.data && r.data.status === 'needs_input') say(opts.boxOnly ? 'Quinn has a question about this one' : 'Quinn needs your call, see its card below', 'warn');
            else say(opts.boxOnly ? 'read, ready for you to approve' : 'proposal ready, review and approve below', 'ok');
          } else if (r && r.status === 429 && tries < WAITS.length) {
            say('waiting for a turn…', 'dim');
            return new Promise(function (go) { setTimeout(go, WAITS[tries]); }).then(function () { return read(id, tries + 1); });
          } else if (r && r.status === 401 && r.data && r.data.detail && r.data.detail.error === 'step_up_required') {
            say('saved and locked as a private paper. It is in Sensitive Documents', 'ok');
          } else say('saved, but ' + statusText(r, 'Quinn could not read it'), 'err');
        });
      }
    }

    function loadQueue(fromLinks) {
      if (opts.boxOnly) { if (state.drop && opts.onRead) opts.onRead(); return; }
      flQuinn.pending().then(function (r) {
        // GET /api/ai/pending answers every employee's drafts (an owner sees the whole account's). This tile's card and
        // collect() fit admin records only, so other drafts (memory notes, document links) are left to the Employees
        // screen's inbox, and the tile only says how many wait there.
        if (r && r.ok) {
          var rows = Array.isArray(r.data) ? r.data : [];
          var waiting = function (d) { return d && (d.status === 'pending' || d.status === 'needs_input'); };
          state.drafts = rows.filter(function (d) { return d && d.tool === 'propose_admin_record'; });
          // W4-06: Quinn's lead drafts from a dropped document get the confirm form (or a one-line pointer)
          state.intake = rows.filter(function (d) { return waiting(d) && isIntake(d); });
          state.links = rows.filter(function (d) { return waiting(d) && d.tool === 'propose_document_link'; }).length;
          state.elsewhere = rows.filter(function (d) {
            if (linksHere() && d && d.tool === 'propose_document_link') return false;
            return waiting(d) && d.tool !== 'propose_admin_record' && !isIntake(d);
          }).length;
          if (state.intake.some(function (d) { return d.status === 'needs_input'; })) loadLists();
          renderQueue();
          if (fromLinks !== true) showLinks(true);
        }
      });
    }

    flQuinn.employees().then(function (r) {
      if (!(r && r.ok)) { host.innerHTML = ''; return; }
      var quinn = (r.data || []).filter(function (e) { return e.key === 'quinn'; })[0];
      state.hired = !!(quinn && quinn.hired);
      render();
      if (state.hired && !opts.boxOnly) { loadQueue(); loadKinds(); }
    });

    // W4-06: the server's live kind list (GET /api/admin-records/kinds) for the "file as" and ask-card pickers.
    // A failed read keeps the labels above; a kind this sign-in cannot read (readable false) is not offered.
    function loadKinds() {
      if (serverKinds || !window.flApi || typeof flApi.callX !== 'function') return;
      Promise.resolve(flApi.callX('GET', '/api/admin-records/kinds')).then(function (r) {
        var rows = r && r.ok && r.data && Array.isArray(r.data.kinds) ? r.data.kinds : null;
        if (!rows) return;
        var list = rows.filter(function (k) { return k && typeof k.kind === 'string' && /^[a-z0-9_]{1,40}$/.test(k.kind); })
          .map(function (k) { return { kind: k.kind, readable: k.readable !== false }; });
        if (!list.length) return;
        serverKinds = list;
        // redraw only the drop box's picker, so nothing typed on a card is lost
        var sel = host.querySelector('#q_kind');
        if (sel) {
          var keep = sel.value;
          sel.innerHTML = kindOptions(keep, true);
          sel.value = keep;
        }
      }, function () {});
    }

    if (!opts.boxOnly && !state.entities.length && window.flEntities) {
      flEntities.list().then(function (rows) {
        if (rows && rows.length) { state.entities = rows; if (state.hired === true) render(); if (state.hired) loadQueue(); }
      });
    }
  }

  // W3-08: the approval inbox (shared/fl-approvals.js) reuses the same proposal/ask card and its
  // collect(), so a Quinn draft looks and checks the same wherever it is approved. Additive only:
  // mount() is unchanged. card(d, entities) -> HTML (every value escaped); collect(cardEl) ->
  // {edits, acks}; KIND_LABEL is a copy, so a caller cannot change Quinn's own words.
  var kindLabelCopy = {};
  Object.keys(KIND_LABEL).forEach(function (k) { kindLabelCopy[k] = KIND_LABEL[k]; });
  // W4-06: intakeCard(d, {entities, properties, vendors}) -> the 'Confirm property / vendor' form for an intake lead
  // draft (every value escaped; '' for any other tool); collectIntake(cardEl, d) -> {edits} for its affirm.
  window.FLQuinn = { mount: mount, card: card, collect: collect, KIND_LABEL: kindLabelCopy,
    intakeCard: intakeCard, collectIntake: collectIntake, filingLine: filingLine, chosenFile: chosenFile, loadFiling: loadFiling, filedWords: filedWords, protectedDraft: protectedDraft, refreshTargets: refreshTargets, INTAKE_TOOLS: Object.keys(INTAKE) };
})();
