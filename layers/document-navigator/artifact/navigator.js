/* Document Navigator — the logic that needs no browser (W2-33). Loaded by index.html as
   window.FLDocNav and by tests/w2_33_docnav.test.js through require().

   What lives here:
     - the folder vocabulary: the server's GET /api/documents/vocabulary when it answers, else the
       same map built in (FALLBACK_VOCAB, kept in step with src/routes/documents_edit.py), so a
       document always files under the folder its KIND belongs to and never under an invented one;
     - record kinds: GET /api/admin-records/kinds (built by another workstream) in whatever of the
       likely shapes it answers, else the four kinds the screen always had;
     - TD-253 counts: files, records, companies and references are counted SEPARATELY, so a name
       typed into a folder never reads as a record that is not there;
     - the person's own folders (tile-state key docnav_folders): folders and which file sits in
       which, a VIEW only — moving a file into your own folder never changes the stored document;
     - the edit form's PATCH body (only the fields that changed) and plain words for each answer.
   No network, no DOM, no globals beyond FLDocNav. */
(function (root) {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // kind slug the drop component derives from a folder name ('Permits & Codes' -> 'permits_codes')
  function slug(name) {
    return String(name || 'general').toLowerCase().replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '').slice(0, 40) || 'general';
  }

  var SENSITIVE = ['tax_return', 'tax_form_1099', 'tax_form_w2', 'tax_form_w4', 'tax_form_i9',
    'tax_form_k1', 'ein_letter', 'ssn_tin_doc', 'owner_pii', 'inbound_unclassified'];
  var COST = ['quote', 'takeoff', 'change_order', 'financial_report', 'deal_analysis'];
  var CONSTRUCTION = ['arch_drawing', 'blueprint', 'change_order', 'quote', 'rendering',
    'site_photo', 'spec', 'submittal', 'takeoff'];   // 'permit' files under Permits

  // [id, label, source tile, upload kind, kinds] — the server's FOLDERS, in the same order.
  var FALLBACK_FOLDERS = [
    ['leases', 'Leases', 'rent-roll', 'lease', ['lease', 'leases', 'lease_addendum']],
    ['insurance', 'Insurance policies', 'insurance', 'insurance',
      ['insurance', 'insurance_policy', 'insurance_policies', 'coi']],
    ['deeds', 'Deeds and titles', 'property-file', 'deed', ['deed', 'title', 'deeds', 'deeds_titles']],
    ['contracts', 'Contracts and closings', 'legal', 'contract',
      ['contract', 'closing', 'closing_statement', 'purchase_agreement', 'contracts', 'contracts_closings']],
    // the Sign tile's drop stores signed copies as 'signed_documents' (B8, mirrors the API's FOLDERS)
    ['signed', 'Signed documents', 'sign', 'signed_documents',
      ['signed_documents', 'signed_lease', 'signed_notice', 'signed_closing']],
    ['tax', 'Tax returns and tax forms', 'taxes', 'tax_return',
      ['tax_return', 'tax_form_1099', 'tax_form_w2', 'tax_form_w4', 'tax_form_i9', 'tax_form_k1', 'tax', 'tax_returns']],
    ['entity', 'Company formation', 'entities', 'entity_formation',
      ['entity_formation', 'operating_agreement', 'articles', 'ein_letter']],
    ['applications', 'Applications and screening', 'tenant-screening', 'application',
      ['application', 'applications', 'screening', 'applications_screening']],
    ['permits', 'Permits and codes', 'compliance', 'permit', ['permit', 'permits', 'permits_codes', 'inspection']],
    ['invoices', 'Invoices and receipts', 'vendors-payables', 'invoice',
      ['invoice', 'receipt', 'invoices', 'invoices_receipts']],
    ['plans', 'Plans, drawings and construction', 'construction-files', 'blueprint',
      CONSTRUCTION.concat(['plans', 'plans_renderings'])],
    ['legal-review', 'Legal review', 'legal', 'legal_review', ['legal_review', 'legal', 'legal_notice']],
    ['personal-info', 'Personal information', 'personal-information', 'owner_pii',
      ['owner_pii', 'ssn_tin_doc', 'personal_info', 'personal_information']],
    ['accounts', 'Bank and card accounts', 'accounts-banking', 'bank_statement',
      ['bank_statement', 'bank_account', 'accounts', 'accounts_bank_cards']],
    ['loans-lenders', 'Loans and lenders', 'loans-lenders', 'loan',
      ['loan', 'loan_document', 'mortgage', 'lender_packet', 'loans', 'loans_lenders']],
    ['vendors-professionals', 'Vendors and professionals', 'vendors-professionals', 'vendor',
      ['vendor', 'vendors', 'vendors_professionals']],
    // what the AI employees write and a person approves (the API's committers/filed_document.py)
    ['reports', 'Reports and letters', null, 'report', ['report', 'letter', 'financial_report', 'deal_analysis']],
    // no drop here: nothing sorts a dropped file, so only inbound mail attachments rest in it
    ['inbox', 'Waiting to be sorted', 'document-navigator', null, ['inbound_unclassified']],
    ['records', 'Other records', null, null, []],
    ['general', 'General', null, 'general', ['general']]
  ];
  var FALLBACK_RECORD_FOLDERS = {
    personal_info: 'personal-info', bank_account: 'accounts', loan: 'loans-lenders',
    vendor: 'vendors-professionals', lease: 'leases', entity_formation: 'entity',
    tax_filing: 'tax', insurance: 'insurance'
  };
  // what the screen showed before GET /api/admin-records/kinds existed
  var FALLBACK_RECORD_KINDS = ['personal_info', 'bank_account', 'loan', 'vendor'];

  var ICONS = {
    leases: '📜', insurance: '🛡️', deeds: '🏠', contracts: '🖋️', signed: '✍️', tax: '🏛️', entity: '🏢',
    applications: '📝', permits: '📋', invoices: '🧾', plans: '📐', 'legal-review': '⚖️',
    'personal-info': '🪪', accounts: '🏦', 'loans-lenders': '💵', 'vendors-professionals': '🧰',
    reports: '📊', inbox: '📥', records: '🗂️', general: '📁'
  };

  // Plain names for the document types a person can pick. A type not named here still files and
  // shows (by its stored name); it is just not offered as a choice in the edit form.
  var KIND_LABELS = {
    lease: 'Lease', lease_addendum: 'Lease addendum', insurance: 'Insurance policy',
    coi: 'Certificate of insurance', deed: 'Deed', title: 'Title', contract: 'Contract',
    closing: 'Closing document', closing_statement: 'Closing statement',
    purchase_agreement: 'Purchase agreement', tax_return: 'Tax return', tax_form_1099: '1099 form',
    tax_form_w2: 'W-2 form', tax_form_w4: 'W-4 form', tax_form_i9: 'I-9 form', tax_form_k1: 'K-1 form',
    entity_formation: 'Company formation papers', operating_agreement: 'Operating agreement',
    articles: 'Articles of organization', ein_letter: 'EIN letter', application: 'Rental application',
    screening: 'Screening report', permit: 'Permit', inspection: 'Inspection report', invoice: 'Invoice',
    receipt: 'Receipt', blueprint: 'Blueprint', arch_drawing: 'Architect drawing', rendering: 'Rendering',
    quote: 'Quote', takeoff: 'Takeoff', spec: 'Specification', submittal: 'Submittal',
    change_order: 'Change order', site_photo: 'Site photo', legal_review: 'Legal review',
    legal_notice: 'Legal notice', owner_pii: 'Owner ID or profile', ssn_tin_doc: 'SSN or TIN page',
    bank_statement: 'Bank statement', loan: 'Loan', loan_document: 'Loan document', mortgage: 'Mortgage',
    lender_packet: 'Lender packet', vendor: 'Vendor document', general: 'General',
    inbound_unclassified: 'Waiting to be sorted',
    // Quinn's own drop box (shared/quinn.js) stores under this type; it files under General
    quinn_intake: 'Added through Quinn\'s drop box'
  };
  var NOT_A_CHOICE = { inbound_unclassified: true, quinn_intake: true };
  function typeLabel(kind) {
    var k = String(kind || 'general');
    return KIND_LABELS[k] || k.replace(/_/g, ' ');
  }
  // The edit form's type list: [{label: folder label, options: [{kind, label, tier}]}], one group
  // per folder, canonical types only — plus the document's current type when it is not one.
  function kindChoices(voc, currentKind) {
    var groups = [], seen = {};
    voc.folders.forEach(function (f) {
      var opts = f.kinds.filter(function (k) { return KIND_LABELS[k] && !NOT_A_CHOICE[k]; })
        .map(function (k) { seen[k] = true; return { kind: k, label: KIND_LABELS[k], tier: isSensitive(voc, k) ? 'sensitive' : (isCost(voc, k) ? 'cost' : 'open') }; });
      if (opts.length) groups.push({ label: f.label, options: opts });
    });
    var cur = String(currentKind || 'general');
    if (!seen[cur]) {
      groups.unshift({ label: 'Current type', options: [{ kind: cur, label: typeLabel(cur),
        tier: isSensitive(voc, cur) ? 'sensitive' : (isCost(voc, cur) ? 'cost' : 'open') }] });
    }
    return groups;
  }

  function tierOf(kind) {
    if (SENSITIVE.indexOf(kind) >= 0) return 'sensitive';
    if (COST.indexOf(kind) >= 0) return 'cost';
    return 'open';
  }

  function fallbackVocab() {
    return {
      folders: FALLBACK_FOLDERS.map(function (f) {
        return { id: f[0], label: f[1], source_tile: f[2], upload_kind: f[3],
                 upload_tier: f[3] ? tierOf(f[3]) : null, kinds: f[4].slice() };
      }),
      fallback_folder: 'general', record_folders: Object.assign({}, FALLBACK_RECORD_FOLDERS),
      record_fallback_folder: 'records', sensitive_kinds: SENSITIVE.slice(), cost_kinds: COST.slice(),
      sensitive_opens_from: 'sensitive-documents'
    };
  }

  // Normalise a vocabulary answer into lookup tables. Anything malformed falls back to the
  // built-in map (source: 'built-in'), so a bad answer can never empty the folder list.
  function normalizeVocab(v) {
    var source = 'server';
    if (!v || !Array.isArray(v.folders) || !v.folders.length) { v = fallbackVocab(); source = 'built-in'; }
    var folders = [], kindFolder = {}, byId = {};
    v.folders.forEach(function (f) {
      if (!f || typeof f.id !== 'string' || !f.id) return;
      var nf = { id: f.id, label: String(f.label || f.id), source_tile: f.source_tile || null,
                 upload_kind: f.upload_kind || null, upload_tier: f.upload_tier || null,
                 kinds: Array.isArray(f.kinds) ? f.kinds.map(String) : [],
                 icon: ICONS[f.id] || '📁', custom: false };
      folders.push(nf); byId[nf.id] = nf;
      nf.kinds.forEach(function (k) { if (!(k in kindFolder)) kindFolder[k] = nf.id; });
    });
    var fallback = byId[v.fallback_folder] ? v.fallback_folder : (folders.length ? folders[folders.length - 1].id : 'general');
    var recFallback = byId[v.record_fallback_folder] ? v.record_fallback_folder : fallback;
    var sens = {}; (v.sensitive_kinds || SENSITIVE).forEach(function (k) { sens[k] = true; });
    var cost = {}; (v.cost_kinds || COST).forEach(function (k) { cost[k] = true; });
    return { folders: folders, byId: byId, kindFolder: kindFolder, fallback: fallback,
             recordFolders: Object.assign({}, v.record_folders || FALLBACK_RECORD_FOLDERS),
             recordFallback: recFallback, sensitive: sens, cost: cost,
             sensitiveOpensFrom: v.sensitive_opens_from || 'sensitive-documents', source: source };
  }

  function folderForKind(voc, kind) {
    var k = String(kind || '').trim().toLowerCase();
    return voc.kindFolder[k] || voc.fallback;
  }
  function isSensitive(voc, kind) { return !!voc.sensitive[String(kind || '')]; }
  function isCost(voc, kind) { return !!voc.cost[String(kind || '')]; }

  // Whether a folder gets a drop box for this viewer. role is GET /api/me's role ('owner',
  // 'genesis', 'user', '' for an account not set up) or null when /api/me did not answer. A drop
  // that stores a protected (sensitive or cost) type is refused by the server for anyone not
  // cleared; /api/me does not say who a member is cleared for, so only the owner and genesis
  // (always cleared) get it, and everyone else gets a plain line instead of a drop that fails.
  // With no answer from /api/me the drop stays as it was.
  var PROTECTED_DROP_NOTE = 'Only people cleared for protected documents can add files here. ' +
    'If the owner has cleared you, add the file under General, then use Edit to give it this type.';
  function dropPlan(voc, folder, role) {
    if (!folder || folder.custom || !folder.upload_kind) return { mount: false, note: null };
    var prot = isSensitive(voc, folder.upload_kind) || isCost(voc, folder.upload_kind);
    if (prot && typeof role === 'string' && role !== 'owner' && role !== 'genesis') {
      return { mount: false, note: PROTECTED_DROP_NOTE };
    }
    return { mount: true, note: null };
  }

  function recordFolder(voc, recordKind) {
    var f = voc.recordFolders[recordKind];
    return (f && voc.byId[f]) ? f : voc.recordFallback;
  }

  // GET /api/admin-records/kinds may answer ["loan", ...], [{kind|key|name, label?, gate?}],
  // or {kinds: [...]}. Returns [{kind, label, gate}] — empty when nothing usable came back.
  function parseRecordKinds(data) {
    var arr = Array.isArray(data) ? data : (data && Array.isArray(data.kinds) ? data.kinds : null);
    if (!arr) return [];
    var seen = {}, out = [];
    arr.forEach(function (x) {
      var k = typeof x === 'string' ? x : (x && (x.kind || x.key || x.name));
      if (typeof k !== 'string' || !/^[a-z0-9_\-]{1,40}$/.test(k) || seen[k]) return;
      seen[k] = true;
      out.push({ kind: k, label: (x && typeof x === 'object' && x.label) ? String(x.label) : k.replace(/_/g, ' '),
                 gate: (x && typeof x === 'object' && x.gate) ? String(x.gate) : null });
    });
    return out;
  }

  // A typed reference names its folder by id ('permits'), display name ('Permits & Codes') or
  // the kind a drop box stores ('lease'): resolve all three; anything else -> the fallback folder.
  function resolveNoteFolder(voc, name) {
    var n = String(name || '');
    if (voc.byId[n]) return n;
    var lower = n.trim().toLowerCase();
    for (var i = 0; i < voc.folders.length; i++) {
      if (voc.folders[i].label.toLowerCase() === lower) return voc.folders[i].id;
    }
    return folderForKind(voc, slug(n));
  }

  // TD-253: count each sort of entry on its own. entry.type is file | record | company | reference.
  function countEntries(entries) {
    var c = { files: 0, records: 0, companies: 0, references: 0, total: 0 };
    (entries || []).forEach(function (e) {
      if (e.type === 'file') c.files++;
      else if (e.type === 'record') c.records++;
      else if (e.type === 'company') c.companies++;
      else if (e.type === 'reference') c.references++;
      else return;
      c.total++;
    });
    return c;
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function countLabel(c) {
    var parts = [];
    if (c.files) parts.push(plural(c.files, 'file', 'files'));
    if (c.records) parts.push(plural(c.records, 'record', 'records'));
    if (c.companies) parts.push(plural(c.companies, 'company', 'companies'));
    if (c.references) parts.push(plural(c.references, 'reference', 'references'));
    return parts.length ? parts.join(' · ') : 'Empty';
  }

  // ── the person's own folders (a view; never changes a stored document) ──────────────────────
  var MAX_CUSTOM = 30;
  function normalizeCustom(state) {
    var s = (state && typeof state === 'object') ? state : {};
    var folders = [], ids = {};
    (Array.isArray(s.folders) ? s.folders : []).forEach(function (f) {
      if (!f || typeof f.id !== 'string' || !/^c_[a-z0-9_]{1,40}$/.test(f.id) || ids[f.id]) return;
      var label = String(f.label || '').trim().slice(0, 40);
      if (!label) return;
      ids[f.id] = true; folders.push({ id: f.id, label: label });
    });
    var assign = {};
    var a = (s.assign && typeof s.assign === 'object') ? s.assign : {};
    Object.keys(a).forEach(function (docId) { if (ids[a[docId]]) assign[docId] = a[docId]; });
    return { folders: folders.slice(0, MAX_CUSTOM), assign: assign };
  }
  function addCustomFolder(state, label) {
    var s = normalizeCustom(state);
    var l = String(label || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!l) return { state: s, error: 'Type a name for the folder.' };
    if (s.folders.length >= MAX_CUSTOM) return { state: s, error: 'You can keep up to ' + MAX_CUSTOM + ' of your own folders.' };
    if (s.folders.some(function (f) { return f.label.toLowerCase() === l.toLowerCase(); })) {
      return { state: s, error: 'You already have a folder with that name.' };
    }
    var base = 'c_' + (slug(l).slice(0, 34) || 'folder'), id = base, n = 2;
    while (s.folders.some(function (f) { return f.id === id; })) id = base + '_' + (n++);
    s.folders.push({ id: id, label: l });
    return { state: s, id: id, error: null };
  }
  function removeCustomFolder(state, id) {
    var s = normalizeCustom(state);
    s.folders = s.folders.filter(function (f) { return f.id !== id; });
    Object.keys(s.assign).forEach(function (d) { if (s.assign[d] === id) delete s.assign[d]; });
    return s;
  }
  function assignDoc(state, docId, folderId) {
    var s = normalizeCustom(state);
    if (!docId) return s;
    if (folderId && s.folders.some(function (f) { return f.id === folderId; })) s.assign[String(docId)] = folderId;
    else delete s.assign[String(docId)];
    return s;
  }

  // Local filter (records, companies, references, and files when server search is unavailable).
  function matchLocal(entries, q) {
    var words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return (entries || []).filter(function (e) {
      var hay = (String(e.name || '') + ' ' + String(e.meta || '') + ' ' + String(e.notes || '')).toLowerCase();
      return words.every(function (w) { return hay.indexOf(w) >= 0; });
    });
  }

  // ── the edit form ───────────────────────────────────────────────────────────────────────────
  // Only what changed goes in the PATCH; a blank company means "no company" (null); blank notes
  // clear them. Returns null when nothing changed.
  function buildPatch(doc, form) {
    var p = {}, f = form || {};
    var name = String(f.name == null ? '' : f.name).trim();
    if (name && name !== String(doc.name || '')) p.name = name;
    var kind = String(f.kind == null ? '' : f.kind).trim().toLowerCase();
    if (kind && kind !== String(doc.kind || 'general')) p.kind = kind;
    var code = String(f.entity_code == null ? '' : f.entity_code).trim();
    if ((code || null) !== (doc.entity_code || null)) p.entity_code = code || null;
    var notes = String(f.notes == null ? '' : f.notes).trim();
    if ((notes || null) !== (doc.notes || null)) p.notes = notes || null;
    return Object.keys(p).length ? p : null;
  }
  function validateForm(form) {
    if (!String((form && form.name) || '').trim()) return 'The name cannot be blank.';
    var k = String((form && form.kind) || '').trim().toLowerCase();
    if (!/^[a-z0-9_\-]{1,40}$/.test(k)) return 'Pick a document type from the list.';
    if (String((form && form.notes) || '').length > 2000) return 'Notes can be up to 2,000 characters.';
    return null;
  }
  function detailText(data) {
    var d = data && data.detail;
    if (typeof d === 'string') return d;
    if (d && typeof d === 'object' && typeof d.message === 'string') return d.message;
    return '';
  }
  // Plain words for an answer to PATCH /api/documents/{id}.
  function editAnswerText(r) {
    if (!r) return 'Nothing was saved. Try again shortly.';
    if (r.ok) return 'Saved.';
    var d = detailText(r.data);
    switch (r.status) {
      case 0: return 'Nothing was saved: no answer from the server, or you are signed out. Sign in and try again.';
      case 403:
        if (d.indexOf('financials_sensitive') >= 0) return 'Not saved: that type is protected, and your role is not cleared for protected documents. Ask the account owner.';
        return 'Not saved. ' + (d ? (d.charAt(0).toUpperCase() + d.slice(1)) + '.' : 'You can look at this file but not change it.');
      case 404: return d && d.indexOf('entity') === 0 ? 'Not saved: that company does not exist.' : 'Not saved: this file is gone, or you can no longer see it.';
      case 405: return 'Editing files is not switched on in this version yet. Nothing was changed.';
      case 409: return 'Someone changed this file while you were editing it. It has been reloaded; make your change again.';
      case 422: return 'Not saved. ' + (d ? d.charAt(0).toUpperCase() + d.slice(1) + '.' : 'Check the fields and try again.');
      default: return 'Not saved: the server had a problem (' + r.status + '). Nothing was changed; try again shortly.';
    }
  }

  var api = {
    esc: esc, slug: slug, tierOf: tierOf, fallbackVocab: fallbackVocab, normalizeVocab: normalizeVocab,
    folderForKind: folderForKind, isSensitive: isSensitive, isCost: isCost, recordFolder: recordFolder,
    dropPlan: dropPlan,
    parseRecordKinds: parseRecordKinds, FALLBACK_RECORD_KINDS: FALLBACK_RECORD_KINDS.slice(),
    resolveNoteFolder: resolveNoteFolder, countEntries: countEntries, countLabel: countLabel,
    normalizeCustom: normalizeCustom, addCustomFolder: addCustomFolder,
    removeCustomFolder: removeCustomFolder, assignDoc: assignDoc, matchLocal: matchLocal,
    typeLabel: typeLabel, kindChoices: kindChoices, buildPatch: buildPatch, validateForm: validateForm, editAnswerText: editAnswerText, ICONS: ICONS
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FLDocNav = api;
})(typeof window !== 'undefined' ? window : this);
