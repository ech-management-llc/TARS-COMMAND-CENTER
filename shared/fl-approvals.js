/* ════════════════════════════════════════════════════════════════
   fl-approvals.js — the approval inbox: every AI proposal waiting for a person (W3-08).

   Lives at shared/fl-approvals.js and is in the service worker's precache list (sw.js ASSETS).
   Load it AFTER shared/fl-api.js (and after shared/quinn.js when Quinn's card should be used).
   Every call is STATUS-CARRYING through flApi.callX ({ok, status, data}, never throws); no token
   handling here, the shared helper owns that.

     GET  /api/ai/employees                    names the employee behind each draft
     GET  /api/ai/pending                      the AI drafts (a Tenant-Owner sees the account's)
     POST /api/ai/pending/{id}/approve         {edits, acks}   THE commit path, a person's click
     POST /api/ai/pending/{id}/reject          {}
     POST /api/ai/pending/{id}/affirm          {kind, entity_code, edits} | {target_type, target_id} | {edits} (W4-06)
                                               (approve and affirm also take file_as, the folder type, when it was changed)
     GET  /api/properties, GET /api/admin-records?kind=vendor   the W4-06 confirm form's pick lists (only when needed)
     GET  /api/calendar/pending                appointment drafts (the Calendar tile's same rows)
     POST /api/calendar/pending/{id}/approve   no body
     POST /api/calendar/pending/{id}/reject    no body

   Public API (window.flApprovals, and module.exports for node tests):
     load()                    -> Promise<{state, items, counts, notes, employees}>
                                  state 'ok' | 'partial' | 'signed_out' | 'not_set_up' | 'error'
     count()                   -> Promise<{state, total}>   the home badge read (two GETs, no drawing)
     normalize(ai, cal, emps)  -> [Item]   pure
     errorWords(res, verb)     -> string   pure
     approve(item, {edits, acks}) / reject(item) / affirm(item, body) -> Promise<{ok, status, msg, data}>
     mount(host, {employee, onChange, onLoad, entities, tools, embedded, onOpenFolder}) -> {reload, setFilter}
                                  tools: draw only these proposal tools; embedded: draw nothing when none waits (Quinn's
                                  drop box); onOpenFolder(id): the page shows Document Navigator's folders itself

   Item (stable for W3-10 and wave 4): {source:'ai'|'calendar', id, status:'pending'|'needs_input',
     employee_key|null, employee_name, via_tars, asked_by|null, tool|null, title, when|null, rationale|null,
     confidence:{score|null, low_fields:[]}, sensitive_fields:[], args:{}, target:'fl'|'google'|null,
     tile|null, created_at}. Two extra fields ride along for drawing only: card (the server's plain
     card, or null) and raw (the row as served).

   L1: nothing here commits on its own. Approve is a person's click and the server re-checks
   everything. Automatic approval (L2) is not read or written here.
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  // The ten AI employees (server: src/services/committers/registry.py EMPLOYEE_KEYS), TARS first.
  var NAMES = { tars: 'TARS', coach: 'Coach', reed: 'Reed', margo: 'Margo', scout: 'Scout',
    jordan: 'Jordan', dean: 'Dean', iris: 'Iris', quinn: 'Quinn', casey: 'Casey' };
  var KEYS = Object.keys(NAMES);
  var NO_NAME = 'your AI team';
  var AI_WAITING = { pending: 1, needs_input: 1 };
  var KIND_LABEL = { personal_info: 'Personal Information', bank_account: 'Accounts & Banking',
    loan: 'Loans & Lenders', vendor: 'Vendors & Professionals', employee: 'People' };
  // A People record (W4-12, kind 'employee') is drawn on the Employees tile, in its People section.
  var KIND_TILE = { personal_info: 'personal-information', bank_account: 'accounts-banking',
    loan: 'loans-lenders', vendor: 'vendors-professionals', employee: 'employees' };
  // Each proposal tool -> the tile that holds what it changes (the card's Open button). Wave 4 step 4.1 (W4-INT):
  // Reed (W4-01b), Margo (W4-02a), Jordan (W4-03), TARS (W4-04a), Dean (W4-04b), Quinn (W4-05a), Iris (W4-05b).
  var TOOL_TILE = { propose_document_link: 'document-navigator',
    propose_property_change: 'property-file', propose_lease_change: 'rent-roll',
    propose_ledger_entry: 'rent-roll', propose_late_fee: 'rent-roll',
    propose_payable: 'vendors-payables', propose_payable_status: 'vendors-payables',
    propose_reserve: 'reserves-capex', propose_insurance_policy: 'insurance',
    propose_work_order: 'maintenance', propose_work_order_update: 'maintenance',
    propose_compliance_item: 'compliance', propose_reno_project: 'build-renovate',
    propose_receipt_payable: 'maintenance',
    propose_deadline: 'calendar', propose_deadline_update: 'calendar',
    propose_punch_task: 'punch-list', propose_punch_task_update: 'punch-list',
    propose_recurring: 'recurring', propose_recurring_update: 'recurring',
    propose_goal: 'goals-growth', propose_goal_update: 'goals-growth', propose_area_toggle: 'system',
    propose_legal_matter: 'legal', propose_legal_matter_update: 'legal',
    propose_applicant_status: 'tenant-screening', propose_entity_update: 'entities',
    propose_admin_record_update: 'document-navigator', propose_admin_record_delete: 'document-navigator',
    propose_document_update: 'document-navigator', propose_plan_section: 'business-plan',
    propose_layer_request: 'add-layer',
    propose_listing: 'website-it', propose_listing_update: 'website-it', propose_social_post: 'social-accounts',
    propose_website_wording: 'website-it', propose_website_listing: 'website-it',
    // Step 4.2: Scout (W4-01a), Margo (W4-02b, W4-09), the document drop's lead drafts (W4-06), inbox filing (W4-14).
    // Wave 5 (W5-INT): Quinn's check record (W4-13) opens the Payroll & Checks screen W5-14 built.
    propose_check: 'payroll', propose_filed_document: 'document-navigator',
    propose_deal_create: 'deal-finder', propose_deal_stage: 'deal-finder', propose_deal_decision: 'deal-finder',
    propose_deal_promote: 'deal-finder',
    propose_transaction_category: 'financials', propose_portfolio_fact: 'portfolio-facts', propose_tax_record: 'taxes',
    propose_intake_payable: 'vendors-payables', propose_intake_insurance: 'insurance',
    propose_intake_compliance: 'compliance',
    propose_lp_update: 'investor-reporting', propose_inbox_route: 'inbox',
    // Margo's 1031 record (W4-10, wired at W4-INT): the board has no 1031 screen (Sell / Exit stays static under A-7),
    // and an exchange shows only as its 45-day and 180-day dates on the Calendar, so that is the tile it opens. A change
    // to one (propose_exchange_1031_update) moves the same dates, so it opens the same tile.
    propose_exchange_1031: 'calendar', propose_exchange_1031_update: 'calendar' };
  // An admin record change opens the tile of the record's own kind when the draft names it (proposed_diff.target.kind).
  var TOOL_ADMIN_CHANGE = { propose_admin_record_update: 'y', propose_admin_record_delete: 'y' };
  // Tools whose server never takes a company change at approval (W4-02a, W4-03, W4-05b): the edit form shows the
  // company as fixed instead of offering an edit the server would ignore or refuse.
  var ENTITY_FIXED = { propose_payable: 'y', propose_payable_status: 'y', propose_reserve: 'y', propose_insurance_policy: 'y',
    propose_work_order: 'y', propose_work_order_update: 'y', propose_compliance_item: 'y', propose_reno_project: 'y',
    propose_receipt_payable: 'y', propose_listing: 'y', propose_listing_update: 'y',
    // step 4.2: W4-02b (financial_books refuses a company change), W4-06 (the lead's own gates), W4-09 (_edits takes
    // narrative and headline only)
    propose_transaction_category: 'y', propose_portfolio_fact: 'y', propose_tax_record: 'y',
    propose_intake_payable: 'y', propose_intake_insurance: 'y', propose_intake_compliance: 'y', propose_lp_update: 'y',
    propose_filed_document: 'y' };
  // Other stored fields a tool's server never takes a change to at approval, drawn as fixed: Reed's late fee keeps only
  // amount and reason (portfolio _FEE_EDITABLE, the rest would be dropped without a word), Margo's status change locks
  // from_status (financial._merge), and a plan section change takes only its value (admin _plan_preauthorize).
  var FIXED_KEYS = { propose_late_fee: ['grace_days', 'oldest_unpaid_due_on'], propose_payable_status: ['from_status'],
    propose_plan_section: ['section'],
    // step 4.2: a category change locks the category it moves from; a tax record stays a tax record
    // (approve_denied_422_kind_pinned); an investor update keeps its quarter; a bill from a document stays unpaid
    // (intake preauthorize refuses status and paid_date edits).
    propose_transaction_category: ['from_category'], propose_tax_record: ['kind'], propose_lp_update: ['period'],
    propose_intake_payable: ['status', 'paid_date'],
    // an employee's document: the person may fix its title and words; its kind and record stay as proposed
    propose_filed_document: ['document_type', 'target_type', 'target_descriptor'] };
  // Tools whose server takes no edit at all at approval (legal EDITABLE[applicant] is empty; admin record delete applies
  // edits through an empty list): the card offers no Edit, only Approve or Turn down.
  // Step 4.2: a promote takes only the deal id (deals._merge_edits with no editable keys), and an inbox filing is
  // approved as proposed (approve_denied_422_no_edits).
  var NO_EDIT = { propose_applicant_status: 'y', propose_admin_record_delete: 'y', propose_deal_promote: 'y',
    propose_inbox_route: 'y' };
  // W4-06: the document drop's lead drafts wait as needs_input until a person confirms the property / vendor; the
  // form for that is shared/quinn.js FLQuinn.intakeCard, drawn here too so the inbox can confirm them.
  var INTAKE_TOOL = { propose_intake_payable: 'y', propose_intake_insurance: 'y', propose_intake_compliance: 'y' };
  var TILE_NAME = { 'personal-information': 'Personal Information', 'accounts-banking': 'Accounts & Banking',
    'loans-lenders': 'Loans & Lenders', 'vendors-professionals': 'Vendors & Professionals',
    'document-navigator': 'Document Navigator', calendar: 'Calendar',
    'property-file': 'Property File', 'rent-roll': 'Rent Roll', 'vendors-payables': 'Vendors & Payables',
    'reserves-capex': 'Reserves & CapEx', insurance: 'Insurance', maintenance: 'Maintenance',
    compliance: 'Compliance', 'build-renovate': 'Build & Renovate', 'punch-list': 'Punch List',
    recurring: 'Recurring', 'goals-growth': 'Goals & Growth', system: 'System', legal: 'Legal',
    'tenant-screening': 'Tenant Screening', entities: 'Entities', 'business-plan': 'Business Plan',
    'add-layer': 'Add a layer', 'website-it': 'Website & IT', 'social-accounts': 'Social Accounts & Posts', employees: 'Employees',
    'deal-finder': 'Deal Finder', financials: 'Financial Dashboard', 'portfolio-facts': 'Portfolio Facts',
    taxes: 'Taxes', 'investor-reporting': 'Investor Reporting', inbox: 'Inbox', payroll: 'Payroll & Checks' };
  var CAL_SOURCE_PERSON = { calendar: 'a person on the Calendar screen' };
  var TOOL_ADMIN = 'propose_admin_record', TOOL_LINK = 'propose_document_link';
  // The server takes a memory note as written or not at all (ai_fact_committer refuses any edit at approval with 422),
  // so its card offers no Edit, the same as a document link.
  var TOOL_FACT = 'remember_fact';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  // a map's own string value for a key a server row names, never something inherited ('constructor', '__proto__')
  function own(map, k) {
    return (typeof k === 'string' && Object.prototype.hasOwnProperty.call(map, k) && typeof map[k] === 'string') ? map[k] : null;
  }
  function strList(x) { return Array.isArray(x) ? x.filter(function (v) { return typeof v === 'string'; }) : []; }
  function words(s) {
    var w = String(s || '').replace(/^propose_/, '').replace(/[_-]+/g, ' ').trim();
    return w ? w.charAt(0).toUpperCase() + w.slice(1) : '';
  }
  function kindLabel(kind) {
    var q = root.FLQuinn && root.FLQuinn.KIND_LABEL;
    // this inbox's own words first (a People record stays 'People'), then Quinn's, then the kind's own name
    return own(KIND_LABEL, kind) || (q && own(q, kind)) || words(kind) || 'admin';
  }
  function callX(method, path, body) {
    var a = root.flApi;
    if (!a || typeof a.callX !== 'function') return Promise.resolve({ ok: false, status: 0, data: null });
    try {
      return Promise.resolve(a.callX(method, path, body)).then(function (r) {
        return r || { ok: false, status: 0, data: null };
      }, function () { return { ok: false, status: 0, data: null }; });
    } catch (e) { return Promise.resolve({ ok: false, status: 0, data: null }); }
  }
  function signedIn() {
    var a = root.flApi;
    return !!(a && typeof a.authed === 'function' && a.authed());
  }
  function pid(x) { return encodeURIComponent(String(x == null ? '' : x)); }
  function detailOf(res) {
    var d = res && res.data && res.data.detail;
    if (typeof d === 'string') return d.trim();
    if (Array.isArray(d)) {
      return d.map(function (x) { return x && typeof x.msg === 'string' ? x.msg : ''; }).filter(Boolean).join('; ');
    }
    return '';
  }
  function sentence(s) {
    s = String(s || '').trim();
    if (!s) return '';
    s = s.charAt(0).toUpperCase() + s.slice(1);
    return /[.!?]$/.test(s) ? s : s + '.';
  }

  // ── normalize: server rows -> Items (pure) ─────────────────────────────────
  function calWhen(row) {
    var cl = root.flCalLogic;
    if (cl && typeof cl.draftWhen === 'function') {
      try { return cl.draftWhen(row); } catch (e) {}
    }
    var p = isObj(row.proposed) ? row.proposed : {};
    if (!p.start_iso) return null;
    return String(p.start_iso) + (p.end_iso ? ' to ' + String(p.end_iso) : '');
  }
  function aiTitle(row, args) {
    if (typeof row.summary === 'string' && row.summary.trim()) return row.summary.trim();
    if (row.tool === TOOL_ADMIN) return 'File a ' + kindLabel(args.kind) + ' record';
    // the committer's own card title (W4-03, W4-INT): plain text, drawn escaped like every other title. It comes before
    // every generic wording (a document link's card names what it links to); only an admin record keeps the inbox's
    // own words above, because its card names the kind by its stored slug.
    if (isObj(row.card) && typeof row.card.title === 'string' && row.card.title.trim()) return row.card.title.trim();
    if (row.tool === TOOL_LINK) return 'Link a document';
    return 'Proposed change: ' + (words(row.tool) || 'unnamed');
  }
  function normalizeAi(row, empById) {
    var args = isObj(row.args) ? row.args : {};
    var conf = isObj(row.confidence) ? row.confidence : {};
    var key = (typeof row.employee_key === 'string' && NAMES[row.employee_key]) ? row.employee_key
      : (empById[String(row.ai_employee_id)] || null);
    var via = Object.prototype.hasOwnProperty.call(row, 'via') && row.via !== undefined
      ? row.via === 'tars' : key !== 'tars';
    var score = (typeof conf.overall === 'number' && isFinite(conf.overall)) ? conf.overall : null;
    var diffTarget = isObj(row.proposed_diff) && isObj(row.proposed_diff.target) ? row.proposed_diff.target : {};
    var tile = (typeof row.tile === 'string' && row.tile) ? row.tile
      : (row.tool === TOOL_ADMIN ? (own(KIND_TILE, args.kind) || 'document-navigator')
        : ((own(TOOL_ADMIN_CHANGE, row.tool) && own(KIND_TILE, diffTarget.kind)) || own(TOOL_TILE, row.tool)));
    // a teammate can ask another to draft something: the card names who asked (TARS is the usual "via TARS")
    var asker = typeof row.delegated_by === 'string' && row.delegated_by !== 'tars' && row.delegated_by !== key ? own(NAMES, row.delegated_by) : null;
    return {
      source: 'ai', id: row.id, status: row.status,
      employee_key: key, employee_name: key ? NAMES[key] : NO_NAME, via_tars: !!via, asked_by: asker || null,
      tool: typeof row.tool === 'string' ? row.tool : null,
      title: aiTitle(row, args), when: null,
      rationale: (typeof row.gate_rationale === 'string' && row.gate_rationale.trim()) ? row.gate_rationale : null,
      confidence: { score: score, low_fields: strList(conf.low_fields) },
      sensitive_fields: strList(conf.sensitive_fields),
      args: args, target: null, tile: tile, created_at: row.created_at || null,
      card: isObj(row.card) ? row.card : null, raw: row
    };
  }
  function normalizeCal(row) {
    var p = isObj(row.proposed) ? row.proposed : {};
    var src = typeof row.source === 'string' ? row.source.trim().toLowerCase() : '';
    var key = NAMES[src] ? src : null;
    var person = !key && CAL_SOURCE_PERSON[src];
    var target = row.target === 'fl' ? 'fl' : 'google';   // the server treats a row with no target as Google
    return {
      source: 'calendar', id: row.id, status: 'pending',
      employee_key: key, employee_name: key ? NAMES[key] : (person || NO_NAME),
      via_tars: key ? key !== 'tars' : !person,
      tool: null,
      title: (typeof p.summary === 'string' && p.summary.trim()) ? p.summary.trim() : 'An appointment with no title',
      when: calWhen(row),
      rationale: (typeof row.gate_rationale === 'string' && row.gate_rationale.trim()) ? row.gate_rationale : null,
      confidence: { score: null, low_fields: [] }, sensitive_fields: [],
      args: p, target: target, tile: 'calendar', created_at: row.created_at || null,
      card: null, raw: row
    };
  }
  function normalize(aiRows, calRows, employees) {
    var empById = {};
    (Array.isArray(employees) ? employees : []).forEach(function (e) {
      if (e && e.id != null && NAMES[e.key]) empById[String(e.id)] = e.key;
    });
    var out = [];
    (Array.isArray(aiRows) ? aiRows : []).forEach(function (r) {
      if (isObj(r) && AI_WAITING[r.status]) out.push(normalizeAi(r, empById));
    });
    (Array.isArray(calRows) ? calRows : []).forEach(function (r) {
      if (isObj(r) && r.status === 'pending') out.push(normalizeCal(r));
    });
    return out.map(function (it, i) { return { it: it, i: i }; }).sort(function (a, b) {
      var x = String(a.it.created_at || ''), y = String(b.it.created_at || '');
      return x < y ? -1 : (x > y ? 1 : a.i - b.i);
    }).map(function (w) { return w.it; });
  }
  function countItems(items) {
    // byEmployee counts everything waiting per employee; aiByEmployee only the AI drafts (the ones an
    // un-hire turns down, since the server's un-hire cancels ai_pending_actions and not calendar drafts).
    var c = { ai: 0, calendar: 0, total: 0, byEmployee: {}, aiByEmployee: {} };
    items.forEach(function (it) {
      if (it.source === 'ai') c.ai++; else c.calendar++;
      c.total++;
      if (it.employee_key) {
        c.byEmployee[it.employee_key] = (c.byEmployee[it.employee_key] || 0) + 1;
        if (it.source === 'ai') c.aiByEmployee[it.employee_key] = (c.aiByEmployee[it.employee_key] || 0) + 1;
      }
    });
    return c;
  }

  // ── outcome words (pure) ───────────────────────────────────────────────────
  // A 409 means "someone already decided" only when the server says so (or says nothing). Other 409s
  // (dates that cannot be read, Google not connected, a committer's duplicate) leave the draft waiting.
  function decided409(res) {
    if (!res || res.status !== 409) return false;
    var said = detailOf(res);
    return !said || /already decided|not approvable|not in an? \w+ state|in flight/i.test(said);
  }
  var VERB = { approve: 'approve', reject: 'turn down', affirm: 'confirm', hire: 'change', read: 'read' };
  function errorWords(res, verb) {
    var st = res ? res.status : 0;
    var said = detailOf(res);
    var v = VERB[verb] || 'change';
    if (!st) return 'Not saved, you look offline.';
    if (st === 401) return 'Your sign-in ran out. Sign in again.';
    if (st === 403) return sentence(said) || ('You are not allowed to ' + v + ' this one.');
    if (st === 404) return 'That draft is gone. The list was refreshed.';
    if (st === 409) {
      if (decided409(res)) return 'Someone already decided this one. The list was refreshed.';
      if (/unparseable|inverted|cannot be committed/i.test(said)) return 'The times on this appointment cannot be read. Turn it down and ask again.';
      return sentence(said) + ' Nothing was saved.';
    }
    if (st === 422) return sentence(said) || 'The server did not accept that. Nothing was saved.';
    if (st === 503) {
      if (/calendar event creation is not enabled/i.test(said)) return 'Google Calendar writes are not turned on yet. Nothing was saved.';
      if (/AI employees|patch 025/i.test(said)) return 'AI drafts are not set up yet, a database update has not been applied. Nothing was saved.';
      // a wave 4 record (investor update, inbox filing, tax record...) whose own patch (068-074) is not applied yet: the
      // queue itself works, so say it is this part, not AI drafts as a whole
      if (/not set up|database update|schema patch/i.test(said)) return 'This part needs a database update that has not been applied yet. Nothing was saved.';
      return 'That part is not turned on yet. Nothing was saved.';
    }
    if (st === 502 && said) return 'The server could not finish this: ' + sentence(said);
    return 'Something went wrong. Nothing was saved.';
  }

  // ── reads ──────────────────────────────────────────────────────────────────
  function readNote(which, res) {
    if (res && res.status === 503) {
      return which === 'ai' ? 'AI drafts are not set up yet, a database update has not been applied.'
        : 'Calendar drafts are not set up yet.';
    }
    if (res && res.status === 401) return 'Your sign-in ran out. Sign in again.';
    return which === 'ai' ? 'AI drafts could not be read just now.' : 'Calendar drafts could not be read just now.';
  }
  function stateOf(a, c) {
    if ((a && a.status === 401) || (c && c.status === 401)) return 'signed_out';
    var okN = (a && a.ok ? 1 : 0) + (c && c.ok ? 1 : 0);
    if (okN === 2) return 'ok';
    if (okN === 1) return 'partial';
    if ((a && a.status === 503) || (c && c.status === 503)) return 'not_set_up';
    return 'error';
  }
  function load() {
    if (!signedIn()) {
      return Promise.resolve({ state: 'signed_out', items: [], counts: countItems([]), notes: [],
        employees: null, employeesRes: null });
    }
    return Promise.all([
      callX('GET', '/api/ai/employees'), callX('GET', '/api/ai/pending'), callX('GET', '/api/calendar/pending')
    ]).then(function (out) {
      var e = out[0], a = out[1], c = out[2];
      var emps = (e.ok && Array.isArray(e.data)) ? e.data : null;
      var items = normalize(a.ok ? a.data : [], c.ok ? c.data : [], emps || []);
      var notes = [];
      if (!a.ok) notes.push(readNote('ai', a));
      if (!c.ok) notes.push(readNote('calendar', c));
      return { state: stateOf(a, c), items: items, counts: countItems(items), notes: notes, aiNote: a.ok ? null : notes[0],
        employees: emps, employeesRes: e };
    });
  }
  function count() {
    if (!signedIn()) return Promise.resolve({ state: 'signed_out', total: 0 });
    return Promise.all([callX('GET', '/api/ai/pending'), callX('GET', '/api/calendar/pending')]).then(function (out) {
      var items = normalize(out[0].ok ? out[0].data : [], out[1].ok ? out[1].data : [], []);
      return { state: stateOf(out[0], out[1]), total: items.length };
    });
  }

  // ── the three verbs ────────────────────────────────────────────────────────
  function finish(res, verb, okMsg) {
    return { ok: !!(res && res.ok), status: res ? res.status : 0,
      msg: res && res.ok ? okMsg(res) : errorWords(res, verb), data: res ? res.data : null };
  }
  function approve(item, got) {
    got = got || {};
    if (!item || item.id == null) return Promise.resolve(finish({ ok: false, status: 404, data: null }, 'approve'));
    if (item.source === 'calendar') {
      return callX('POST', '/api/calendar/pending/' + pid(item.id) + '/approve').then(function (res) {
        return finish(res, 'approve', function (r) {
          return 'Approved: ' + item.title + '. It is on the calendar now.' +
            (r.data && r.data.recorded === false ? ' (Its approval note could not be updated; nothing more is needed from you.)' : '');
        });
      });
    }
    var body = { edits: isObj(got.edits) ? got.edits : null, acks: strList(got.acks) };
    if (typeof got.file_as === 'string' && got.file_as) body.file_as = got.file_as;   // only when the person changed the folder
    return callX('POST', '/api/ai/pending/' + pid(item.id) + '/approve', body).then(function (res) {
      var fw = res && res.ok ? quinnFn('filedWords', item.raw, res.data, got.file_as) : null;
      var out = finish(res, 'approve', function () { return 'Approved: ' + item.title + '. It is saved and logged.' + (fw ? ' ' + fw.text : ''); });
      if (fw && fw.folder) out.folder = fw.folder;
      return out;
    });
  }
  function reject(item) {
    if (!item || item.id == null) return Promise.resolve(finish({ ok: false, status: 404, data: null }, 'reject'));
    var p = item.source === 'calendar'
      ? callX('POST', '/api/calendar/pending/' + pid(item.id) + '/reject')
      : callX('POST', '/api/ai/pending/' + pid(item.id) + '/reject', {});
    return p.then(function (res) {
      return finish(res, 'reject', function () { return 'Turned down: ' + item.title + '. Nothing was saved.'; });
    });
  }
  function affirm(item, body) {
    if (!item || item.source !== 'ai') {
      return Promise.resolve({ ok: false, status: 0, msg: 'Calendar drafts have nothing to confirm.', data: null });
    }
    return callX('POST', '/api/ai/pending/' + pid(item.id) + '/affirm', isObj(body) ? body : {}).then(function (res) {
      return finish(res, 'affirm', function () { return 'Confirmed. It now waits for your OK below.'; });
    });
  }

  // ── drawing ────────────────────────────────────────────────────────────────
  function quinnReady() { return !!(root.FLQuinn && typeof root.FLQuinn.card === 'function' && typeof root.FLQuinn.collect === 'function'); }
  // Quinn's folder helpers (shared/quinn.js); absent on a page without it, and then no folder line is drawn
  function quinnFn(name, a, b, c) {
    var q = root.FLQuinn;
    if (!q || typeof q[name] !== 'function') return null;
    try { return q[name](a, b, c); } catch (e) { return null; }
  }
  function filing(item) { return item.source === 'ai' ? (quinnFn('filingLine', item.raw) || '') : ''; }

  // ── a link draft Quinn could not place: the person picks the record ─────────
  // [type, words, list read]. A company is linked by its code, everything else by its id.
  var LINK_TYPES = [['property', 'Property', '/api/properties'], ['entity', 'Company', '/api/entities'], ['deal', 'Deal', '/api/deals'],
    ['lease', 'Lease', '/api/leases'], ['work_order', 'Work order', '/api/work-orders'], ['admin_record', 'Vendor', '/api/admin-records?kind=vendor']];
  function linkType(t) { return LINK_TYPES.filter(function (x) { return x[0] === t; })[0] || null; }
  function linkRows(type, rows) {
    return (Array.isArray(rows) ? rows : []).filter(isObj).map(function (r) {
      if (type === 'entity') return { id: r.code, name: r.name || r.code };
      if (type === 'admin_record') return { id: r.id, name: r.label || 'A record with no name' };
      if (type === 'lease') return { id: r.id, name: 'Lease' + (r.starts_on ? ' from ' + r.starts_on : '') + (r.status ? ' (' + r.status + ')' : '') };
      if (type === 'work_order') {
        var det = isObj(r.details) ? r.details : {};
        return { id: r.id, name: String(det.summary || det.issue || String(r.notes || '').split('\n')[0] || 'Work order').slice(0, 80) + (r.status ? ' (' + r.status + ')' : '') };
      }
      return { id: r.id, name: r.address || 'One with no address' };
    }).filter(function (o) { return o.id != null && o.id !== ''; });
  }
  function linkRecordOptions(type, recs, cur) {
    if (recs === undefined) return '<option value="">Loading your list…</option>';
    if (recs === null) return '<option value="">Your list could not be read. Try again shortly.</option>';
    var rows = linkRows(type, recs);
    if (!rows.length) return '<option value="">None on file yet</option>';
    return '<option value="">— pick one —</option>' + rows.map(function (o) {
      return '<option value="' + esc(o.id) + '"' + (String(o.id) === String(cur || '') ? ' selected' : '') + '>' + esc(o.name) + '</option>';
    }).join('');
  }
  // The first papers of a new account are about a property nobody has set up yet, so the card can add it from the
  // address Quinn read. The person checks the address and presses the button; nothing is added on its own.
  function linkAddress(item) {
    var c = isObj(item.raw.confidence) ? item.raw.confidence : {};
    return (item.args.target_type === 'property' && !c.source_sensitive && typeof item.args.target_descriptor === 'string') ? item.args.target_descriptor.trim() : '';
  }
  function plainAddress(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
  function sameProperty(recs, address) {
    var want = plainAddress(address);
    return !want ? null : (Array.isArray(recs) ? recs : []).filter(function (r) { return isObj(r) && plainAddress(r.address) === want; })[0] || null;
  }
  function linkPick(item, recs) {
    var known = item.args.target_id ? null : sameProperty(recs.property, linkAddress(item));
    return item.args.target_id || (known && known.id) || '';
  }
  function linkForm(item, recs) {
    var t = linkType(item.args.target_type) ? item.args.target_type : 'property';
    var probs = isObj(item.raw.confidence) && isObj(item.raw.confidence.problems) ? item.raw.confidence.problems : {};
    return (probs.content ? '<div class="small ap-warn">Quinn could not read this file, so check it yourself.</div>' : '') +
      '<div class="small ap-warn">This one needs more from you. Pick what this file belongs to.</div>' +
      '<div class="ap-btns" data-aplink="' + esc(item.id) + '">' +
      '<select class="ap-in" data-aplinktype="1" aria-label="Kind of record">' + LINK_TYPES.map(function (x) {
        return '<option value="' + esc(x[0]) + '"' + (x[0] === t ? ' selected' : '') + '>' + esc(x[1]) + '</option>';
      }).join('') + '</select>' +
      '<select class="ap-in" data-aplinkrec="1" style="max-width:100%" aria-label="Record">' + linkRecordOptions(t, recs[t], linkPick(item, recs)) + '</select>' +
      '<div data-apnewprop="1" class="small" style="flex-basis:100%"' + (t === 'property' ? '' : ' hidden') + '>Not on your list? Check the address and add it: ' +
      '<input class="ap-in" data-apnewaddr="1" style="max-width:100%" maxlength="200" aria-label="Address of the new property" value="' + esc(linkAddress(item)) + '"> ' +
      '<button type="button" class="ap-btn" data-apaddprop="1">Add this property</button></div></div>';
  }
  function editable(k, v, tool) {
    if (k.charAt(0) === '_' || /_id$/.test(k)) return false;
    if (k === 'entity_code' && own(ENTITY_FIXED, tool)) return false;
    if (own(NO_EDIT, tool)) return false;
    var fixed = typeof tool === 'string' && Object.prototype.hasOwnProperty.call(FIXED_KEYS, tool) ? FIXED_KEYS[tool] : null;
    if (fixed && fixed.indexOf(k) >= 0) return false;
    return typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && isFinite(v));
  }
  function multiLine(s) { return /[\r\n]/.test(s) || s.length > 160; }
  // What a control reads back for a string it was drawn with: browsers turn CRLF into LF, and the HTML parser drops one
  // line break right after <textarea>. A value that differs only that way was not touched by the person.
  function sameText(typed, orig) {
    var a = String(typed).replace(/\r\n?/g, '\n'), b = String(orig).replace(/\r\n?/g, '\n');
    return a === b || (b.charAt(0) === '\n' && a === b.slice(1));
  }
  function btn(act, id, label, extra) {
    return '<button type="button" class="ap-btn ap-' + esc(act) + '" data-apact="' + esc(act) + '" data-apid="' + esc(id) + '"' + (extra || '') + '>' + esc(label) + '</button>';
  }
  function openBtn(tile, label) {
    return '<button type="button" class="ap-btn" data-apopen="' + esc(tile) + '">' + esc(label) + '</button>';
  }
  function fieldList(item) {
    var rows = [];
    if (item.card && Array.isArray(item.card.fields)) {
      item.card.fields.forEach(function (f) { if (Array.isArray(f) && f.length >= 2) rows.push([f[0], f[1]]); });
    } else {
      Object.keys(item.args).forEach(function (k) {
        var v = item.args[k];
        if (v == null || typeof v === 'object') return;
        rows.push([words(k), v]);
      });
    }
    if (!rows.length) return '';
    return '<div class="ap-fields">' + rows.map(function (r) {
      return '<div class="ap-f"><span class="ap-k">' + esc(r[0]) + '</span><span class="ap-v">' + esc(r[1]) + '</span></div>';
    }).join('') + '</div>';
  }
  // An employee's document is read before it is filed: its whole text, on the card.
  function documentText(item) {
    if (item.tool !== 'propose_filed_document' || typeof item.args.body !== 'string') return '';
    return '<div class="small" style="font-weight:800;margin-top:6px">The document</div>' +
      '<div class="small" data-apdoc="1" tabindex="0" role="region" aria-label="The document" style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:320px;' +
      'overflow:auto;border:1px solid var(--line,#2a2d3a);border-radius:8px;padding:10px 12px;margin:4px 0 6px">' +
      esc(item.args.body) + '</div>';
  }
  function editForm(item) {
    var keys = Object.keys(item.args);
    if (!keys.some(function (k) { return editable(k, item.args[k], item.tool); })) {
      return '<div class="ap-edit" data-apedit="' + esc(item.id) + '" hidden><div class="small dim">Nothing on this one can be changed here.</div></div>';
    }
    return '<div class="ap-edit" data-apedit="' + esc(item.id) + '" hidden>' + keys.map(function (k) {
      var v = item.args[k];
      if (!editable(k, v, item.tool)) {
        if (v == null || typeof v === 'object') return '';
        return '<div class="ap-f"><span class="ap-k">' + esc(words(k)) + '</span><span class="ap-v">' + esc(v) + ' <span class="small dim">(cannot be changed here)</span></span></div>';
      }
      var type = typeof v;
      // A single-line input drops line breaks from its value, so a multi-line (or long) string is drawn as a textarea.
      var input = type === 'boolean'
        ? '<input type="checkbox" data-apfield="' + esc(k) + '" data-aptype="boolean"' + (v ? ' checked' : '') + '>'
        : (type === 'string' && multiLine(v))
          ? '<textarea class="ap-in" rows="' + (item.tool === 'propose_filed_document' ? 16 : 4) + '" data-apfield="' + esc(k) + '" data-aptype="string">' + esc(v) + '</textarea>'
          : '<input class="ap-in" data-apfield="' + esc(k) + '" data-aptype="' + esc(type) + '" value="' + esc(v) + '">';
      return '<label class="ap-f"><span class="ap-k">' + esc(words(k)) + '</span>' + input + '</label>';
    }).join('') + '<div class="small dim">The server checks every change again before anything is saved.</div></div>';
  }
  function acksBlock(item) {
    if (!item.sensitive_fields.length) return '';
    return '<div class="ap-acks"><div class="small ap-warn">Sensitive: tick each one after you check it yourself.</div>' +
      item.sensitive_fields.map(function (f) {
        return '<label class="small ap-ack"><input type="checkbox" data-apack="' + esc(f) + '"> ' + esc(f) + '</label>';
      }).join('') + '</div>';
  }
  function whoLine(item) {
    if (item.employee_key === 'tars' && !item.via_tars) return 'From TARS';
    var name = item.employee_name.charAt(0).toUpperCase() + item.employee_name.slice(1);
    if (item.asked_by) return name + ', asked by ' + item.asked_by;
    return name + (item.via_tars ? ', via TARS' : '');
  }
  function confLine(item) {
    if (typeof item.confidence.score !== 'number') return '';
    var pct = Math.round(Math.max(0, Math.min(1, item.confidence.score)) * 100);
    var low = item.confidence.low_fields.length ? ' Check these yourself: ' + item.confidence.low_fields.join(', ') + '.' : '';
    return '<div class="small ap-conf">' + esc('How sure the AI is: ' + pct + '%.') + (low ? ' <span class="ap-warn">' + esc(low) + '</span>' : '') + '</div>';
  }
  function reasoning(item) {
    if (!item.rationale) return '';
    return '<div class="ap-why"><div class="small ap-why-h">The AI\'s reasoning, check it yourself</div><div class="small">' + esc(item.rationale) + '</div></div>';
  }
  // Quinn's company dropdown lists only the companies this sign-in can read, and that list may be empty
  // (not loaded yet, failed, or the draft's company is not in it). Without the draft's own company as an
  // option, collect() would send entity_code null and the server would overwrite the draft's company.
  function withDraftEntity(item, entities) {
    var list = Array.isArray(entities) ? entities.slice() : [];
    var code = item && item.args && item.args.entity_code;
    if (typeof code === 'string' && code && !list.some(function (e) { return e && e.code === code; })) {
      list.push({ code: code, name: 'The company on the draft' });
    }
    return list;
  }
  function tileName(t) { return TILE_NAME[t] || words(t); }
  function intakeReady() { return !!(root.FLQuinn && typeof root.FLQuinn.intakeCard === 'function' && typeof root.FLQuinn.collectIntake === 'function'); }
  function cardBody(item, entities, lists, recs) {
    var id = item.id;
    if (item.source === 'calendar') {
      var p = item.args || {};
      return '<div class="small">' + esc(item.when || 'Time not readable') + (p.location ? esc(' · ' + p.location) : '') + '</div>' +
        (item.target === 'google' ? '<div class="small dim">This one would go to Google Calendar.</div>' : '') +
        reasoning(item) +
        '<div class="ap-btns">' + btn('approve', id, 'Approve') + btn('reject', id, 'Turn down') + '</div>';
    }
    if (item.tool === TOOL_ADMIN) {
      if (quinnReady()) {
        var html = '';
        try { html = root.FLQuinn.card(item.raw, withDraftEntity(item, entities)); } catch (e) { html = ''; }
        if (html) return '<div class="ap-quinn" data-apquinn="' + esc(id) + '">' + html + '</div>';
      }
      return fieldList(item) + reasoning(item) +
        '<div class="small dim">Open Document Navigator to approve this one.</div>' +
        '<div class="ap-btns">' + openBtn('document-navigator', 'Open Document Navigator') + btn('reject', id, 'Turn down') + '</div>';
    }
    if (item.status === 'needs_input' && own(INTAKE_TOOL, item.tool)) {
      if (intakeReady()) {
        var form = '';
        try {
          form = root.FLQuinn.intakeCard(item.raw, { entities: withDraftEntity(item, entities),
            properties: lists ? lists.properties : undefined, vendors: lists ? lists.vendors : undefined });
        } catch (e) { form = ''; }
        if (form) return '<div class="ap-intake" data-apintake="' + esc(id) + '">' + form + '</div>';
      }
      return fieldList(item) + reasoning(item) +
        '<div class="small ap-warn">Confirm the property' + (item.tool === 'propose_intake_payable' ? ' and vendor' : '') +
        ' in Quinn\'s drop box on Document Navigator before this can be approved.</div>' +
        '<div class="ap-btns">' + openBtn('document-navigator', 'Open Document Navigator') + btn('reject', id, 'Turn down') + '</div>';
    }
    if (item.status === 'needs_input' && item.tool === TOOL_LINK && !quinnFn('protectedDraft', item.raw) &&
        !(isObj(item.raw.confidence) && item.raw.confidence.source_sensitive)) {
      return fieldList(item) + reasoning(item) + linkForm(item, recs || {}) + filing(item) +
        '<div class="ap-btns">' + btn('linkto', id, 'Confirm') + btn('reject', id, 'Turn down') + '</div>';
    }
    if (item.status === 'needs_input') {
      // a protected file cannot go on a record everyone reads: the way on is the Sensitive Documents screen
      if (item.tool === TOOL_LINK) return fieldList(item) + reasoning(item) + filing(item) +
        '<div class="small ap-warn">This file is protected, so it cannot be put on a record other people can read.</div>' +
        '<div class="ap-btns">' + openBtn('sensitive-documents', 'Open Sensitive Documents') + btn('reject', id, 'Turn down') + '</div>';
      return fieldList(item) + reasoning(item) + filing(item) +
        '<div class="small ap-warn">This one needs more from you.</div>' +
        '<div class="ap-btns">' + (item.tile ? openBtn(item.tile, 'Open ' + tileName(item.tile)) : '') + btn('reject', id, 'Turn down') + '</div>';
    }
    var locked = item.sensitive_fields.length ? ' disabled' : '';
    var canEdit = item.tool !== TOOL_LINK && item.tool !== TOOL_FACT && !own(NO_EDIT, item.tool);
    return fieldList(item) + documentText(item) + confLine(item) + reasoning(item) + acksBlock(item) + (canEdit ? editForm(item) : '') + filing(item) +
      '<div class="ap-btns">' + btn('approve', id, 'Approve', locked) + (canEdit ? btn('edit', id, 'Edit') : '') + btn('reject', id, 'Turn down') + '</div>';
  }
  // Approve several at once: only papers Quinn is sure about, filed on a record, and vendor records. Anything about
  // money or identity, a protected file, a field to check, or a doubt is approved on its own card, one at a time.
  // The server re-checks each one exactly as it does for a single click.
  function easy(item) {
    if (item.source !== 'ai' || item.status !== 'pending' || item.sensitive_fields.length || item.confidence.low_fields.length) return false;
    if (!(item.tool === TOOL_LINK || (item.tool === TOOL_ADMIN && item.args.kind === 'vendor' && quinnReady()))) return false;
    var conf = isObj(item.raw.confidence) ? item.raw.confidence : {};
    if (isObj(conf.problems) && Object.keys(conf.problems).length) return false;
    if (conf.source_sensitive || conf.sensitive_link_blocked || conf.photo_release || quinnFn('protectedDraft', item.raw)) return false;
    return item.confidence.score !== null && item.confidence.score >= 0.8;
  }
  function severalBar(n) {
    return n < 2 ? '' : '<div class="ap-card" data-apseveral="1"><div class="small">' + n + ' of these are ready to approve together. Tick the ones you have looked at.</div>' +
      '<div class="ap-btns"><button type="button" class="ap-btn" data-aptickall="1">Tick all ' + n + '</button>' +
      '<button type="button" class="ap-btn ap-approve" data-apgo="1" disabled>Approve the ticked (0)</button></div></div>';
  }
  function cardHtml(item, entities, lists, recs, tick) {
    var head = '<div class="ap-who small">' + esc(whoLine(item)) + (item.status === 'needs_input' ? ' <span class="ap-flag">needs your call</span>' : '') + '</div>' +
      '<div class="ap-title">' + esc(item.title) + '</div>';
    if (tick && easy(item)) head = '<label class="small" style="float:right;cursor:pointer"><input type="checkbox" data-aptick="1" aria-label="' + esc('Tick: ' + item.title) + '"> Tick</label>' + head;
    return '<div class="ap-card" data-apcard="' + esc(item.source + ':' + item.id) + '">' + head + cardBody(item, entities, lists, recs) + '</div>';
  }

  function inFrame() { try { return !!(root.parent && root.parent !== root); } catch (e) { return false; } }
  function post(msg) {
    try {
      if (inFrame()) root.parent.postMessage(msg, root.location.origin);
    } catch (e) {}
  }

  function mount(host, opts) {
    opts = opts || {};
    var state = { filter: NAMES[opts.employee] ? opts.employee : null, result: null, msg: '', msgCls: '', entities: opts.entities || [], dirty: false,
      lists: null, listsAsked: false, recs: {}, folder: null };
    if (!host) return { reload: function () { return Promise.resolve(null); }, setFilter: function () {} };
    // Anything typed or ticked on a card marks the inbox as edited, so a late redraw never wipes it.
    function markDirty() { state.dirty = true; }
    host.addEventListener('input', markDirty);
    host.addEventListener('change', markDirty);

    function byKey(it) { return it.source + ':' + it.id; }
    function findItem(key) {
      var items = (state.result && state.result.items) || [];
      for (var i = 0; i < items.length; i++) if (byKey(items[i]) === key) return items[i];
      return null;
    }
    function itemFor(el) {
      var c = el.closest('[data-apcard]');
      return c ? findItem(c.getAttribute('data-apcard')) : null;
    }
    function say(text, cls) {
      state.msg = text || ''; state.msgCls = cls || '';
      var m = host.querySelector('[data-apmsg]');
      state.folder = null;
      if (m) { m.textContent = state.msg; m.className = 'ap-msg small ' + state.msgCls; }
    }

    function render() {
      var r = state.result;
      var top = '<div class="ap-msg small ' + esc(state.msgCls) + '" data-apmsg="1" role="status" aria-live="polite">' + esc(state.msg) +
        (state.folder ? ' <button type="button" class="ap-btn" data-apfolder="' + esc(state.folder) + '">Open the folder</button>' : '') + '</div>';
      if (!r) { host.innerHTML = top + '<div class="small muted">Loading what is waiting for your OK…</div>'; return; }
      if (r.state === 'signed_out') {
        host.innerHTML = top + '<div class="small">Sign in to see what is waiting for your OK.</div>';
        return;
      }
      var shownNotes = opts.embedded ? (r.aiNote ? [r.aiNote] : []) : r.notes;
      var notes = shownNotes.map(function (n) { return '<div class="small err">' + esc(n) + '</div>'; }).join('');
      var items = state.filter ? r.items.filter(function (it) { return it.employee_key === state.filter; }) : r.items;
      if (Array.isArray(opts.tools)) items = items.filter(function (it) { return it.source === 'ai' && opts.tools.indexOf(it.tool) >= 0; });
      if (opts.embedded && !items.length) { state.dirty = false; host.innerHTML = (state.msg ? top : '') + notes; wire(); return; }
      var filt = state.filter
        ? '<div class="small ap-filter">' + esc('Showing only ' + NAMES[state.filter] + '’s proposals.') + ' <button type="button" class="ap-btn" data-apfilter="">Show everyone</button></div>'
        : '';
      var body;
      if (!items.length) {
        if (r.state === 'ok' || r.state === 'partial') {
          body = '<div class="small muted">' + esc(state.filter ? 'Nothing from ' + NAMES[state.filter] + ' is waiting for your OK.' : 'Nothing is waiting for your OK.') + '</div>';
        } else body = '';
      } else {
        var ready = items.filter(easy).length;
        body = severalBar(ready) + items.map(function (it) { return cardHtml(it, state.entities, state.lists, state.recs, ready > 1); }).join('');
      }
      state.dirty = false;
      host.innerHTML = top + notes + filt + body +
        (opts.embedded ? '' : '<div class="small dim ap-foot">Nothing here happens until a person approves it. Turned down means nothing is saved.</div>');
      wire();
      quinnFn('loadFiling', host, items.map(function (it) { return it.raw; }));
      host.querySelectorAll('[data-aplinktype]').forEach(function (s) { loadRecs(s.value); });
    }

    function after(res, verb, b) {
      if (res.ok) {
        say(res.msg, 'ok');
        state.folder = res.folder || null;
        return reload().then(function (r) {
          var counts = r ? r.counts : null;
          if (typeof opts.onChange === 'function') { try { opts.onChange(counts); } catch (e) {} }
          var msg = { type: 'tcc:approvals-changed', total: counts ? counts.total : 0 };
          // An approved TARS area toggle answers with the account's new board_setup: hand it to the board, which adopts
          // it at once, so a setup click before its own re-read answers cannot write the old areas back (W4-04a C-2).
          if (verb === 'approve' && res.data && isObj(res.data.board_setup)) msg.board_setup = res.data.board_setup;
          post(msg);
          return res;
        });
      }
      say(res.msg, 'err');
      if (res.status === 401) post({ type: 'tcc:signin:request' });
      if (res.status === 404 || decided409(res)) return reload().then(function () { return res; });
      // Any other refusal keeps the card as the person left it (typed edits, ticks, picks): only the
      // status line changes, and the clicked button works again so they can fix it and retry.
      if (b) b.disabled = false;
      return Promise.resolve(res);
    }

    function genericEdits(cardEl, item) {
      var box = cardEl.querySelector('[data-apedit]');
      if (!box || box.hidden) return null;
      var edits = {}, n = 0;
      box.querySelectorAll('[data-apfield]').forEach(function (inp) {
        var k = inp.getAttribute('data-apfield'), t = inp.getAttribute('data-aptype');
        if (!Object.prototype.hasOwnProperty.call(item.args, k) || !editable(k, item.args[k], item.tool)) return;
        var v;
        if (t === 'boolean') v = !!inp.checked;
        else if (t === 'number') { v = Number(inp.value); if (inp.value === '' || !isFinite(v)) v = inp.value; }
        else v = inp.value;
        if (typeof v === 'string' && typeof item.args[k] === 'string' && sameText(v, item.args[k])) return;
        if (v !== item.args[k]) { edits[k] = v; n++; }
      });
      return n ? edits : null;
    }
    function withFile(body, cardEl) {
      var f = quinnFn('chosenFile', cardEl);
      if (f) body.file_as = f;
      return body;
    }
    function acksOf(cardEl) {
      var acks = [];
      cardEl.querySelectorAll('[data-apack]').forEach(function (cb) { if (cb.checked) acks.push(cb.getAttribute('data-apack')); });
      return acks;
    }
    function relock(cardEl, approveSel) {
      var all = cardEl.querySelectorAll(approveSel.ack), n = 0;
      all.forEach(function (cb) { if (cb.checked) n++; });
      var b = cardEl.querySelector(approveSel.btn);
      if (b) b.disabled = all.length !== n;
    }
    // One after another through the same approve call, each with what is typed or picked on its own card. Stops when
    // the sign-in ends or the server stops answering; what was not approved stays in the list with its reason.
    function approveTicked() {
      var todo = [], good = 0, bad = [], stopped = 0;
      host.querySelectorAll('[data-aptick]').forEach(function (cb) {
        var item = cb.checked ? itemFor(cb) : null, cardEl = cb.closest('[data-apcard]'), q = cardEl.querySelector('[data-qcard]');
        if (item && easy(item)) todo.push({ item: item, got: q ? root.FLQuinn.collect(q) : withFile({ edits: null, acks: [] }, cardEl) });
      });
      if (!todo.length) return Promise.resolve();
      host.querySelectorAll('button, input, select, textarea').forEach(function (x) { x.disabled = true; });
      function next(i) {
        if (i >= todo.length) return Promise.resolve();
        say('Approving ' + (i + 1) + ' of ' + todo.length + '…', 'muted');
        return approve(todo[i].item, todo[i].got).then(function (res) {
          if (res.ok) good++;
          else if (!decided409(res)) bad.push(todo[i].item.title + ' (' + res.msg + ')');
          if (res.status === 401 || res.status === 0) { stopped = todo.length - i - 1; if (res.status === 401) post({ type: 'tcc:signin:request' }); return null; }
          return next(i + 1);
        });
      }
      return next(0).then(function () {
        say('Approved ' + good + ' of ' + todo.length + '.' + (bad.length ? ' Not approved: ' + bad.slice(0, 5).join('; ') + (bad.length > 5 ? ' and ' + (bad.length - 5) + ' more' : '') + '.' : '') +
          (stopped ? ' Stopped there; ' + stopped + ' not tried.' : ''), bad.length ? 'err' : 'ok');
        return reload();
      }).then(function (r) {
        var counts = r ? r.counts : null;
        if (typeof opts.onChange === 'function') { try { opts.onChange(counts); } catch (e) {} }
        post({ type: 'tcc:approvals-changed', total: counts ? counts.total : 0 });
      });
    }
    function countTicked() {
      var n = 0, go = host.querySelector('[data-apgo]');
      host.querySelectorAll('[data-aptick]').forEach(function (cb) { if (cb.checked) n++; });
      if (go) { go.disabled = !n; go.textContent = 'Approve the ticked (' + n + ')'; }
    }
    function confirmReject(item) {
      try { return root.confirm('Turn down "' + item.title + '"? Nothing is saved, and this cannot be undone.'); } catch (e) { return false; }
    }

    // The record list for one kind of link, read once; a failed read is asked again when the kind is picked again.
    // Only the pickers of that kind are redrawn, so a folder picked meanwhile stays picked.
    function loadRecs(type) {
      var t = linkType(type);
      if (!t || Array.isArray(state.recs[type])) return;
      if (state.recs[type] === undefined || state.recs[type] === null) {
        callX('GET', t[2]).then(function (x) {
          state.recs[type] = (x && x.ok && Array.isArray(x.data)) ? x.data : null;
          host.querySelectorAll('[data-aplink]').forEach(function (w) {
            var ts = w.querySelector('[data-aplinktype]'), rs = w.querySelector('[data-aplinkrec]');
            var it = itemFor(w);
            if (ts.value === type) rs.innerHTML = linkRecordOptions(type, state.recs[type], rs.value || (it && it.args.target_type === type ? linkPick(it, state.recs) : ''));
          });
        });
      }
    }
    // Add the property on this card, then pick it here and on every other card about the same address.
    function addProperty(wrap, b) {
      var address = wrap.querySelector('[data-apnewaddr]').value.trim();
      if (!address) { say('Type the address of the property first.', 'err'); return; }
      if (!Array.isArray(state.recs.property)) { say('Your property list has not loaded yet. Try again in a moment.', 'err'); state.recs.property = undefined; loadRecs('property'); return; }
      function choose(p, words) {
        host.querySelectorAll('[data-aplink]').forEach(function (w) {
          var rs = w.querySelector('[data-aplinkrec]'), same = w === wrap || plainAddress(w.querySelector('[data-apnewaddr]').value) === plainAddress(address);
          if (w.querySelector('[data-aplinktype]').value === 'property') rs.innerHTML = linkRecordOptions('property', state.recs.property, w === wrap ? p.id : rs.value || (same ? p.id : ''));
        });
        say(words + ' It is picked below. Press Confirm to go on.', 'ok');
      }
      var known = sameProperty(state.recs.property, address);
      if (known) { choose(known, 'That property is already on your list.'); return; }
      b.disabled = true;
      say('Adding the property…', 'muted');
      callX('POST', '/api/properties', { address: address }).then(function (x) {
        b.disabled = false;
        if (!(x && x.ok && isObj(x.data) && x.data.id)) { say('The property was not added' + (x && x.status === 403 ? ': your login may not add properties.' : '. Try again shortly.'), 'err'); return; }
        state.recs.property = state.recs.property.concat([x.data]);
        if (state.lists && Array.isArray(state.lists.properties)) {
          state.lists.properties = state.lists.properties.concat([x.data]);
          if (root.FLQuinn && typeof root.FLQuinn.refreshTargets === 'function') host.querySelectorAll('[data-apintake] [data-qintake]').forEach(function (f) { root.FLQuinn.refreshTargets(f, state.lists); });
        }
        choose(x.data, 'Added ' + address + '.');
      }, function () { b.disabled = false; say('The property was not added. Try again shortly.', 'err'); });
    }

    function wire() {
      host.querySelectorAll('[data-aptick]').forEach(function (cb) { cb.addEventListener('change', countTicked); });
      host.querySelectorAll('[data-aptickall]').forEach(function (b) {
        b.addEventListener('click', function () { markDirty(); host.querySelectorAll('[data-aptick]').forEach(function (cb) { cb.checked = true; }); countTicked(); });
      });
      host.querySelectorAll('[data-apgo]').forEach(function (b) { b.addEventListener('click', approveTicked); });
      host.querySelectorAll('[data-aplinktype]').forEach(function (s) {
        s.addEventListener('change', function () {
          var rs = s.closest('[data-aplink]').querySelector('[data-aplinkrec]');
          if (state.recs[s.value] === null) state.recs[s.value] = undefined;
          rs.innerHTML = linkRecordOptions(s.value, state.recs[s.value], '');
          var np = s.closest('[data-aplink]').querySelector('[data-apnewprop]');
          if (np) np.hidden = s.value !== 'property';
          loadRecs(s.value);
        });
      });
      host.querySelectorAll('[data-apaddprop]').forEach(function (b) {
        b.addEventListener('click', function () { addProperty(b.closest('[data-aplink]'), b); });
      });
      host.querySelectorAll('[data-apfolder]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (typeof opts.onOpenFolder === 'function') opts.onOpenFolder(b.getAttribute('data-apfolder'));
          else post({ type: 'tcc:open-layer', layer: 'document-navigator' });
        });
      });
      host.querySelectorAll('[data-apfilter]').forEach(function (b) {
        b.addEventListener('click', function () { setFilter(b.getAttribute('data-apfilter') || null); });
      });
      host.querySelectorAll('[data-apopen]').forEach(function (b) {
        b.addEventListener('click', function () { post({ type: 'tcc:open-layer', layer: b.getAttribute('data-apopen') }); });
      });
      host.querySelectorAll('[data-apack]').forEach(function (cb) {
        cb.addEventListener('change', function () { relock(cb.closest('[data-apcard]'), { ack: '[data-apack]', btn: '[data-apact="approve"]' }); });
      });
      host.querySelectorAll('[data-apact]').forEach(function (b) {
        b.addEventListener('click', function () {
          var item = itemFor(b); if (!item) return;
          var act = b.getAttribute('data-apact'), cardEl = b.closest('[data-apcard]');
          if (act === 'edit') {
            var box = cardEl.querySelector('[data-apedit]');
            if (box) { box.hidden = !box.hidden; b.textContent = box.hidden ? 'Edit' : 'Stop editing'; }
            return;
          }
          if (act === 'linkto') {
            var ts = cardEl.querySelector('[data-aplinktype]'), rs = cardEl.querySelector('[data-aplinkrec]');
            if (!rs || !rs.value) { say('Pick what this file belongs to first.', 'err'); return; }
            b.disabled = true;
            say('Confirming…', 'muted');
            affirm(item, withFile({ target_type: ts.value, target_id: rs.value }, cardEl)).then(function (res) { return after(res, act, b); });
            return;
          }
          if (act === 'reject' && !confirmReject(item)) return;
          b.disabled = true;
          say(act === 'approve' ? 'Approving…' : 'Turning it down…', 'muted');
          var p = act === 'approve'
            ? approve(item, withFile({ edits: item.source === 'ai' ? genericEdits(cardEl, item) : null, acks: acksOf(cardEl) }, cardEl))
            : reject(item);
          p.then(function (res) { return after(res, act, b); });
        });
      });
      // W4-06: the 'Confirm property / vendor' form (shared/quinn.js intakeCard): confirm sends only what the person
      // changed; the server re-runs the lead's own checks as this person.
      host.querySelectorAll('[data-apintake]').forEach(function (wrap) {
        wrap.querySelectorAll('[data-qact]').forEach(function (b) {
          b.addEventListener('click', function () {
            var item = itemFor(b); if (!item) return;
            var act = b.getAttribute('data-qact');
            if (act === 'reject' && !confirmReject(item)) return;
            if (act !== 'reject' && act !== 'affirm') return;
            b.disabled = true;
            var p;
            if (act === 'affirm') {
              var form = wrap.querySelector('[data-qintake]') || wrap;
              var got = {};
              try { got = root.FLQuinn.collectIntake(form, item.raw) || {}; } catch (e) { got = {}; }
              say('Confirming…', 'muted');
              p = affirm(item, withFile({ edits: isObj(got.edits) ? got.edits : {} }, form));
            } else { say('Turning it down…', 'muted'); p = reject(item); }
            p.then(function (res) { return after(res, act, b); });
          });
        });
      });
      // Quinn's own card (shared/quinn.js): its approve / reject / affirm buttons and check-offs
      host.querySelectorAll('[data-apquinn]').forEach(function (wrap) {
        wrap.querySelectorAll('[data-qack]').forEach(function (cb) {
          cb.addEventListener('change', function () { relock(wrap, { ack: '[data-qack]', btn: '[data-qact="approve"]' }); });
        });
        wrap.querySelectorAll('[data-qact]').forEach(function (b) {
          b.addEventListener('click', function () {
            var item = itemFor(b); if (!item) return;
            var act = b.getAttribute('data-qact');
            var qcard = wrap.querySelector('[data-qcard]') || wrap;
            var got = root.FLQuinn.collect(qcard);
            if (act === 'reject' && !confirmReject(item)) return;
            b.disabled = true;
            var p;
            if (act === 'approve') { say('Approving…', 'muted'); p = approve(item, got); }
            else if (act === 'reject') { say('Turning it down…', 'muted'); p = reject(item); }
            else if (act === 'affirm') {
              var ks = qcard.querySelector('[data-qkindsel]');
              say('Confirming…', 'muted');
              p = affirm(item, withFile({ kind: ks ? ks.value : null, entity_code: got.edits.entity_code, edits: got.edits }, qcard));
            } else { b.disabled = false; return; }
            p.then(function (res) { return after(res, act, b); });
          });
        });
      });
    }

    // W4-06: the property and vendor pick lists for the confirm form, read only when an intake draft waits for one.
    // A failed read stays null and the form says so, keeping the draft's own pick; it is asked again on the next
    // reload (an approve, a turn-down, a refresh), never in a loop. When the lists arrive after something was typed
    // or ticked, only the intake forms' pickers are redrawn (W4-INT RB-1 / RC-6), so nothing typed is wiped and the
    // form never stays on "Loading your property list…".
    function loadLists(r) {
      if (state.listsAsked || !r || !Array.isArray(r.items)) return;
      if (!r.items.some(function (it) { return it.status === 'needs_input' && own(INTAKE_TOOL, it.tool); })) return;
      state.listsAsked = true;
      var get = function (path) {
        return callX('GET', path).then(function (x) { return (x && x.ok && Array.isArray(x.data)) ? x.data : null; });
      };
      Promise.all([get('/api/properties'), get('/api/admin-records?kind=vendor')]).then(function (out) {
        state.lists = { properties: out[0], vendors: out[1] };
        if (out[0] === null || out[1] === null) state.listsAsked = false;
        if (!state.dirty) { render(); return; }
        if (root.FLQuinn && typeof root.FLQuinn.refreshTargets === 'function') {
          Array.prototype.forEach.call(host.querySelectorAll('[data-apintake] [data-qintake]'), function (f) {
            root.FLQuinn.refreshTargets(f, state.lists);
          });
        }
      });
    }
    function reload() {
      return load().then(function (r) {
        state.result = r;
        render();
        loadLists(r);
        if (typeof opts.onLoad === 'function') { try { opts.onLoad(r); } catch (e) {} }
        return r;
      }, function () {
        state.result = { state: 'error', items: [], counts: countItems([]), notes: ['What is waiting for your OK could not be read just now.'], employees: null, employeesRes: null };
        render();
        return state.result;
      });
    }
    function setFilter(key) {
      state.filter = NAMES[key] ? key : null;
      render();
    }

    render();
    if (!state.entities.length && root.flEntities && typeof root.flEntities.list === 'function' && signedIn()) {
      try {
        Promise.resolve(root.flEntities.list()).then(function (rows) {
          if (Array.isArray(rows) && rows.length) {
            state.entities = rows;
            // redraw for the fuller company list only while nothing on the cards has been touched
            if (state.result && !state.dirty) render();
          }
        }, function () {});
      } catch (e) {}
    }
    reload();
    return { reload: reload, setFilter: setFilter };
  }

  var flApprovals = {
    load: load, count: count, normalize: normalize, errorWords: errorWords,
    approve: approve, reject: reject, affirm: affirm, mount: mount,
    KEYS: KEYS.slice(), NAMES: (function () { var o = {}; KEYS.forEach(function (k) { o[k] = NAMES[k]; }); return o; })(),
    _esc: esc
  };
  if (!root.flApprovals) root.flApprovals = flApprovals;
  if (typeof module !== 'undefined' && module.exports) module.exports = flApprovals;
})(typeof window !== 'undefined' ? window : globalThis);
