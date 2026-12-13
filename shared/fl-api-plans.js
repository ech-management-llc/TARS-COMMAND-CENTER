/* ════════════════════════════════════════════════════════════════
   fl-api-plans.js — the Business Plan screen, wired to the plan the Lender Packet reads (W2-37).

   Before this file the screen saved its eight sections to the person's own tile-state copy, and
   the Lender Packet read the account's ACTIVE row in /api/business-plans, which nothing on the
   board wrote. This file closes that gap. Load it after fl-auth.js, fl-api.js and fl-state.js.

   window.flBusinessPlans — the API client (status-carrying {ok, status, data}, never throws):
     list(status?)  get(id)  create(plan)  update(id, patch)  del(id)  source(id)  uploadSource(file)

   window.FLPlanModel — pure helpers (tested without a browser):
     fromPlan(plan) -> {mode, sections}        the eight sections out of one plan row
     toPayload(st, plan) -> {title, summary, strategy, details}
                       exec -> summary, market -> strategy, the other six -> details.sections,
                       the screen's mode -> details.mode; every other details key the plan
                       already carries (source_document_id) is kept; targets are never touched
     pickPlan(rows, me, {tenant, mayActivate, preferId}) -> the plan to open: the one this person
                       last chose, else the active plan when the caller may edit it (the owner),
                       else the caller's own newest draft, else the active plan (read-only), else
                       nothing. Another person's draft is NEVER opened by itself; rows of another
                       company (the platform account sees them all) are never picked.
     choices(rows, me, opts) -> the plans this person can switch between on the card
     fromStored(v, legacyMode) -> {mode, sections} from a stored copy, the legacy flat shape too
     pickEarlier(loadAnswer, deviceCopy) -> which copy of the earlier screen's text is newest
     saveProblem(r, verb) -> {words, offline}  plain words for a failed call
     basedOnWords(src) -> the "Based on" line for GET /api/business-plans/{id}/source

   window.FLPlanScreen.mount() — takes over the Business Plan screen's existing elements
   (#bp-seg, #bp-persist, #bp-mode-note, #bp-body, #bp-to-lender) and adds a plan card above the
   sections: what status the plan is in, a chooser when the account holds more than one plan this
   person can open, the owner's "Make this the plan lenders see" control, archive, delete (with a
   confirm), and "Drop an existing plan" (the file is uploaded through flDocuments and its id
   stored as details.source_document_id; the "Based on" row reads it back).

   WHERE TEXT IS KEPT. Two browser copies, both this person's own (FLState, TD-264):
     - the earlier screen's copy (tile-state 'business_plan' + fl_business_plan_v1): personal notes.
       It is written only while the account cannot take plans at all (before the database update,
       an older API, no answer), exactly as the screen worked before this file. Its text moves into
       the account ONLY when the person presses "Save it to my account as a draft" (a member's
       notes become a draft the owner can read, so it is never done silently); after that the copy
       is marked moved_to_plan and never offered again.
     - the device copy of the account plan (fl_business_plan_draft_v1): {plan_id, base, sections,
       pending}. pending:false mirrors what the account has; pending:true holds words typed here
       that the account has not taken (a failed save, no signal). On the next visit (or when the
       connection returns) pending words go to their plan by themselves when the plan has not
       changed since; otherwise the person decides (keep this device's words or the account's;
       save words whose plan is gone as a new draft or discard them). Nothing typed is dropped
       without the person's say.
     - the kept words (fl_business_plan_unsaved_v1): {items: [{key, plan_id, base, mode, sections,
       refused, saved_at}]}, one entry per set of words. When the person opens another plan while
       the open one (or a new plan not created yet: plan_id null) holds words the account has not
       taken, the words go here first, the card says so, and lists them. Opening an entry asks:
       put the words back into their plan, save them as a new draft (the plan is gone, or the
       server refused them for good), or discard them (with a confirm). An entry leaves only on
       the person's say or once the account has its words. Switching plans is never refused for
       unsaved words and never drops them.

   WHO MAY DO WHAT IS DECIDED BY THE SERVER. The owner-only controls are hidden from a member as a
   courtesy; the API refuses a member's activation (403) whatever the screen shows, and the screen
   repeats the server's own sentence when it does.

   ONE WRITE AT A TIME. Every plan write (section saves, activation, archive, the "Based on"
   change, delete) goes through one queue, and each body is built when its turn comes, so a
   section save can never undo a "Based on" change sent just before it.
   ════════════════════════════════════════════════════════════════ */
(function () {
  if (window.flBusinessPlans) return;

  var PATH = '/api/business-plans';
  var NO_ANSWER = { ok: false, status: 0, data: null };

  function callX(method, path, body) {
    if (!window.flApi || !flApi.callX) return Promise.resolve(NO_ANSWER);
    return flApi.callX(method, path, body);
  }
  function enc(id) { return encodeURIComponent(String(id)); }

  window.flBusinessPlans = {
    list: function (status) {
      return callX('GET', PATH + (status ? ('?status=' + encodeURIComponent(status)) : ''));
    },
    get: function (id) { return callX('GET', PATH + '/' + enc(id)); },
    create: function (plan) { return callX('POST', PATH, plan); },
    update: function (id, patch) { return callX('PATCH', PATH + '/' + enc(id), patch); },
    del: function (id) { return callX('DELETE', PATH + '/' + enc(id)); },
    source: function (id) { return callX('GET', PATH + '/' + enc(id) + '/source'); },
    // A dropped plan file goes into the ONE document store; the plan keeps only its id.
    uploadSource: function (file) {
      if (!window.flDocuments || !flDocuments.upload) return Promise.resolve(NO_ANSWER);
      return flDocuments.upload(file, { kind: 'business_plan' });
    },
  };

  // ── the model (pure) ─────────────────────────────────────────────────────────────────────

  // id, title, the live source automatic updates would read, the manual placeholder
  var SECTIONS = [
    ['exec', 'Executive Summary', 'Portfolio + Goals', 'Two or three sentences: who you are, what you own/buy, and the goal.'],
    ['company', 'Company & Entities', 'Entities tile', 'List the entities, ownership, and management structure.'],
    ['market', 'Market & Strategy', 'Market & Deals + Strategy', 'Your market, buy box, and the strategy/edge.'],
    ['portfolio', 'Portfolio & Pipeline', 'Portfolio + Deal pipeline', 'Current holdings + what is under contract / in the pipeline.'],
    ['financials', 'Financials & Capital Rules', 'Financial Dashboard + Capital Rules', 'Revenue, NOI, debt, liquidity, and how you stack vs. your rules.'],
    ['capital', 'Use of Funds / Capital Plan', 'Your ask', 'How much you are raising/borrowing and exactly how it will be used.'],
    ['team', 'Team', 'Team & Access', 'Who does what: principals, PM, contractors, lender, attorney, CPA.'],
    ['risks', 'Risks & Mitigants', 'Risk Watchlist', 'The honest risks and how you protect against each.']
  ];
  var SECTION_IDS = SECTIONS.map(function (s) { return s[0]; });
  var DETAIL_IDS = ['company', 'portfolio', 'financials', 'capital', 'team', 'risks'];
  var DEFAULT_TITLE = 'Business plan';

  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function text(v) { return typeof v === 'string' ? v : ''; }
  function blankToNull(v) { v = text(v); return v.trim() ? v : null; }

  function emptyState() { return { mode: 'manual', sections: {} }; }

  function fromPlan(plan) {
    var st = emptyState();
    if (!isObj(plan)) return st;
    var d = isObj(plan.details) ? plan.details : {};
    var secs = isObj(d.sections) ? d.sections : {};
    if (text(plan.summary)) st.sections.exec = plan.summary;
    if (text(plan.strategy)) st.sections.market = plan.strategy;
    DETAIL_IDS.forEach(function (id) { if (text(secs[id])) st.sections[id] = secs[id]; });
    if (d.mode === 'auto' || d.mode === 'manual') st.mode = d.mode;
    return st;
  }

  function toPayload(st, plan) {
    st = isObj(st) ? st : emptyState();
    var s = isObj(st.sections) ? st.sections : {};
    var base = isObj(plan) && isObj(plan.details) ? plan.details : {};
    var details = {};
    Object.keys(base).forEach(function (k) { details[k] = base[k]; });   // keep source_document_id etc.
    var secs = {};
    DETAIL_IDS.forEach(function (id) { secs[id] = blankToNull(s[id]); });
    details.sections = secs;
    details.mode = st.mode === 'auto' ? 'auto' : 'manual';
    return {
      title: (isObj(plan) && text(plan.title).trim()) ? plan.title : DEFAULT_TITLE,
      summary: blankToNull(s.exec),
      strategy: blankToNull(s.market),
      details: details,
    };
  }

  // A stored copy -> {mode, sections}. Takes the current shape {mode, sections:{id:text}} and the
  // earlier screen's legacy flat shape {id:text} (its mode then came from the fl_bizplan_mode key).
  function fromStored(v, legacyMode) {
    if (!isObj(v)) return null;
    var st = emptyState();
    var src = isObj(v.sections) ? v.sections : v;
    SECTION_IDS.forEach(function (id) { if (typeof src[id] === 'string') st.sections[id] = src[id]; });
    var m = isObj(v.sections) ? v.mode : null;
    if (m !== 'auto' && m !== 'manual') m = legacyMode;
    st.mode = m === 'auto' ? 'auto' : 'manual';
    return st;
  }

  function anyText(st) {
    var secs = (st && st.sections) || {};
    return SECTION_IDS.some(function (k) { return !!text(secs[k]).trim(); });
  }

  // the same words (a blank section and a missing one are the same), the same mode
  function sameText(a, b) {
    var sa = (a && a.sections) || {}, sb = (b && b.sections) || {};
    if (((a && a.mode) || 'manual') !== ((b && b.mode) || 'manual')) return false;
    return SECTION_IDS.every(function (id) { return (blankToNull(sa[id]) || '') === (blankToNull(sb[id]) || ''); });
  }

  function savedAt(v) { var t = isObj(v) ? Date.parse(v.saved_at || '') : NaN; return isNaN(t) ? 0 : t; }

  // The earlier screen's text: the account's tile-state row is preferred (it is the copy the
  // earlier screen itself trusted, and another device may have written it last); this device's
  // copy wins only when it was written later than the row (stamped by this file, e.g. typed while
  // the tile-state save could not reach the server). loadAnswer is FLState.load's {value, source}.
  function pickEarlier(loadAnswer, local) {
    var srv = (isObj(loadAnswer) && loadAnswer.source === 'server' && loadAnswer.value != null) ? loadAnswer.value : null;
    if (srv == null) return isObj(local) ? local : null;
    if (isObj(local) && savedAt(local) > savedAt(srv)) return local;
    return srv;
  }

  function stamp(r) { var t = Date.parse((r && (r.updated_at || r.created_at)) || ''); return isNaN(t) ? 0 : t; }
  function isMine(r, me) { return !!me && isObj(r) && String(r.created_by) === String(me); }

  // active and draft rows of this company, newest first (the server's order too)
  function liveRows(rows, tenant) {
    if (!Array.isArray(rows)) return [];
    var live = rows.filter(function (r) {
      if (!(isObj(r) && r.id != null && (r.status === 'active' || r.status === 'draft'))) return false;
      return !tenant || r.tenant_id === undefined || String(r.tenant_id) === String(tenant);
    });
    live.sort(function (a, b) { return stamp(b) - stamp(a); });
    return live;
  }

  // the rows this person may open on the card: the active plan, their own drafts, and (for the
  // owner) the drafts other people in the account saved
  function choices(rows, me, opts) {
    opts = opts || {};
    return liveRows(rows, opts.tenant).filter(function (r) {
      return r.status === 'active' || isMine(r, me) || !!opts.mayActivate;
    });
  }

  function pickPlan(rows, me, opts) {
    opts = opts || {};
    var live = choices(rows, me, opts);
    if (opts.preferId != null) {
      var pref = live.filter(function (r) { return String(r.id) === String(opts.preferId); })[0];
      if (pref) return pref;
    }
    var active = live.filter(function (r) { return r.status === 'active'; })[0];
    if (active && opts.mayActivate) return active;
    var mine = live.filter(function (r) { return r.status === 'draft' && isMine(r, me); })[0];
    return mine || active || null;
  }

  function serverWords(r) {
    var d = r && r.data && r.data.detail;
    return (typeof d === 'string' && d.trim()) ? d.trim() : '';
  }

  // Plain words for a failed call. offline = true when the account cannot take the text right now
  // (the screen keeps it on this device and tries again later).
  function saveProblem(r, verb) {
    var st = r ? r.status : 0;
    verb = verb || 'save';
    if (st === 0) {
      var signedIn = !!(window.flApi && flApi.authed && flApi.authed());
      if (window.flApi && flApi.authExpired && flApi.authExpired()) {
        return { words: 'Your session expired. Sign in again; your text is kept on this device.', offline: true };
      }
      return signedIn
        ? { words: 'Can\'t reach your account right now. Your text is kept on this device.', offline: true }
        : { words: 'Saved on this device only. Sign in to keep your plan in your account.', offline: true };
    }
    if (st === 503) {
      return { words: 'Plans can\'t be saved to your account yet: a database update is still pending. Your text is kept on this device.', offline: true };
    }
    if (st === 404 && verb === 'list') {
      return { words: 'Saving plans to your account isn\'t available yet. Your text is kept on this device.', offline: true };
    }
    if (st === 403) {
      return { words: serverWords(r) || 'You are not allowed to ' + verb + ' this plan.', offline: false };
    }
    if (st === 404) {
      return { words: serverWords(r) || 'That plan was not found. It may have been deleted.', offline: false };
    }
    if (st === 422) {
      return { words: serverWords(r) || 'One of the values was not accepted.', offline: false };
    }
    return { words: 'Something went wrong on our side, so this was not done. Please try again.', offline: false };
  }

  function basedOnWords(src) {
    if (!isObj(src)) return '';
    if (src.state === 'attached' && isObj(src.document)) return 'Based on: ' + text(src.document.name || 'an uploaded document');
    if (src.state === 'not_visible') return 'Based on an uploaded document you can\'t open.';
    if (src.state === 'removed') return 'Based on a document that has since been deleted.';
    if (src.state === 'unreadable') return 'Based on a document that can\'t be found.';
    return '';
  }

  var STATUS_WORDS = {
    draft: 'Draft. Lenders don\'t see this yet.',
    active: 'This is the plan lenders see in your Lender Packet.',
    none: 'No plan saved to your account yet. Start writing and it saves as a draft.',
    archived: 'Plan archived. It is kept in your account; writing here starts a new draft.',
  };

  // unsaved words waiting for the person's decision: [what happened, yes button, no button]
  var HOLD_WORDS = {
    earlier: ['You have plan text from before that is not in your account yet. It is shown below.',
      'Save it to my account as a draft', 'Not now'],
    conflict: ['This device has words for this plan that were not saved, and the plan has changed in your account since. The words from this device are shown below. Which should the plan keep?',
      'Use this device\'s words', 'Use the account\'s words'],
    orphan: ['This device has words that were not saved to your account, and the plan they were for is gone or can no longer be changed by you. They are shown below.',
      'Save them as a new draft', 'Discard them'],
    unsaved: ['This device has words that were not saved to your account yet. They are shown below.',
      'Save them as a new draft', 'Discard them'],
    kept: ['This device has words for this plan that were not saved to your account. They are shown below.',
      'Put them back in this plan', 'Discard them'],
    // the plan changed in the account after the words were kept: putting them back would replace
    // the newer text unseen, so they become a new draft or are discarded (BW1). The third button
    // shows the plan as the account has it; the words stay listed on the card.
    kept_changed: ['This device has words for this plan that were not saved to your account, and the plan has changed in your account since. Putting them back would replace the newer text, so you can save them as a new draft instead. The words from this device are shown below.',
      'Save them as a new draft', 'Discard them', 'Not now: show the plan as your account has it'],
  };

  window.FLPlanModel = {
    SECTIONS: SECTIONS, DETAIL_IDS: DETAIL_IDS, STATUS_WORDS: STATUS_WORDS, HOLD_WORDS: HOLD_WORDS,
    fromPlan: fromPlan, toPayload: toPayload, pickPlan: pickPlan, choices: choices,
    fromStored: fromStored, pickEarlier: pickEarlier, sameText: sameText,
    saveProblem: saveProblem, basedOnWords: basedOnWords, emptyState: emptyState,
  };

  // ── the screen ───────────────────────────────────────────────────────────────────────────

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var STATE_KEY = 'business_plan', PLAN_KEY = 'fl_business_plan_v1', MODE_KEY = 'fl_bizplan_mode';
  var DRAFT_KEY = 'fl_business_plan_draft_v1', PICK_KEY = 'fl_business_plan_pick_v1';
  var KEPT_KEY = 'fl_business_plan_unsaved_v1';
  var SAVE_DEBOUNCE_MS = 900, RETRY_MS = 20000;
  function noop() {}

  function mount(opts) {
    opts = opts || {};
    var doc = opts.document || document;
    var win = opts.window || window;
    var now = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };
    var api = window.flBusinessPlans;
    function $(id) { return doc.getElementById(id); }

    var S = {
      st: emptyState(),
      plan: null,            // the server row being edited, or null (nothing saved to the account yet)
      rows: [],              // the list answer (filtered to this company when used)
      server: 'unknown',     // 'ready' | 'offline' (the account cannot take plans) | 'unknown'
      slot: 'old',           // where typing is kept while offline: 'old' (personal notes) | 'new' (device copy)
      offlineCtx: null,      // {plan_id, base} of the device copy's plan while offline
      mayActivate: false,    // owner or the platform account in its own company (a courtesy: the server decides)
      me: null,
      tenant: null,
      note: '',              // the last plain-words message for the plan card
      archived: false,       // the plan was just archived (status line says so)
      source: null,          // GET .../source answer for the current plan
      busy: false,
      holds: [],             // unsaved words waiting for the person's decision, first shown first
      unlocked: null,        // another person's draft the owner chose to edit
      saveFailed: false,     // the last save could not reach the account; retried later
      refused: false,        // the last save was refused for good (403): not a connection problem
      saveErr: false,        // the last save failed for any reason (a 500, a 422 too): the badge says so (B7)
      retryAt: 0,
    };
    var timer = null, saving = null, dirty = false, connecting = null, edits = 0, oldTyped = false;
    var refusedAt = -1, keptN = 0;
    var chain = Promise.resolve();

    function serial(fn) {
      var p = chain.then(fn).then(null, function () { return false; });
      chain = p.then(noop, noop);
      return p;
    }
    function iso() { return new Date(now()).toISOString(); }

    // ── browser copies (this person's, TD-264) ──
    function F() { return window.FLState || null; }
    // The person the screen opened for (TD-264). Once someone else, or nobody, holds the browser
    // (a session that ended while a save was out, a sign-out in another window), nothing more is
    // written to the browser copies: FLState would put it in the shared signed-out copy or in the
    // next person's, where another person could read it (BW2). Words typed before that are already
    // in the person's own copy and come back on their return.
    function acctNow() {
      var f = F();
      try { return (f && typeof f.account === 'function') ? (f.account() || null) : undefined; } catch (e) { return undefined; }
    }
    var asAtMount = acctNow();
    function samePerson() { return asAtMount === undefined || acctNow() === asAtMount; }
    function lsGet(k) { var f = F(); return (f && f.local) ? f.local(k) : null; }
    function lsSet(k, v) { var f = F(); if (f && f.setLocal && samePerson()) f.setLocal(k, v); }
    function legacyMode() {
      try {
        var f = F(); if (!(f && f.storageKey && win.localStorage)) return null;
        return win.localStorage.getItem(f.storageKey(MODE_KEY));
      } catch (e) { return null; }
    }
    function copyOf(st) {
      st = st || emptyState();
      return { mode: st.mode === 'auto' ? 'auto' : 'manual', sections: Object.assign({}, st.sections || {}) };
    }
    function planCtx() {
      if (S.plan) return { plan_id: S.plan.id, base: S.plan.updated_at || null };
      return S.offlineCtx || { plan_id: null, base: null };
    }
    function writeDevice(pending) {
      var c = planCtx(), st = copyOf(S.st);
      lsSet(DRAFT_KEY, { plan_id: c.plan_id, base: c.base, mode: st.mode, sections: st.sections,
        pending: !!pending, saved_at: iso() });
    }
    function clearDevice() {
      lsSet(DRAFT_KEY, { plan_id: null, base: null, mode: 'manual', sections: {}, pending: false, saved_at: iso() });
    }
    // holds whose words live in the device copy (kept words have their own copy: h.stash)
    function deviceHeld() { return S.holds.some(function (h) { return h.kind !== 'earlier' && !h.stash; }); }
    function localWrite(pending) {
      if (!F() || !samePerson()) return;    // another person's (or the shared signed-out) copy: BW2
      if (S.slot === 'old') {               // personal notes, the old way (tile-state)
        oldTyped = true;
        if (F().save) F().save(STATE_KEY, PLAN_KEY, { mode: S.st.mode, sections: copyOf(S.st).sections, saved_at: iso() });
        return;
      }
      if (deviceHeld()) return;             // undecided words stay exactly where they are
      if (readOnly()) return;               // a plan this person cannot change is not their copy
      writeDevice(pending);
    }
    function markEarlierMoved() {
      var f = F();
      if (f && f.save && samePerson()) f.save(STATE_KEY, PLAN_KEY, { mode: 'manual', sections: {}, moved_to_plan: true, saved_at: iso() });
    }
    function writePick(id) { lsSet(PICK_KEY, id == null ? null : String(id)); }
    function deviceHas(st, id) {
      var dev = lsGet(DRAFT_KEY);
      return isObj(dev) && dev.pending === true && sameText(fromStored(dev), st) &&
        (id == null ? dev.plan_id == null : (dev.plan_id != null && String(dev.plan_id) === String(id)));
    }

    // ── kept words: unsaved words of a plan the person left (or of a new plan not created yet) ──
    function keptAll() {
      var v = lsGet(KEPT_KEY), items = (isObj(v) && Array.isArray(v.items)) ? v.items : [];
      return items.filter(function (e) { return isObj(e) && isObj(e.sections) && typeof e.key === 'string' && !!e.key; });
    }
    function keptWrite(items) { lsSet(KEPT_KEY, { items: items }); }
    function keptGet(key) { return keptAll().filter(function (e) { return e.key === key; })[0] || null; }
    function keptDrop(key) { keptWrite(keptAll().filter(function (e) { return e.key !== key; })); }
    function keptIsFor(e, id) { return id == null ? e.plan_id == null : (e.plan_id != null && String(e.plan_id) === String(id)); }
    function keptForPlan(id) {
      if (id == null) return null;
      return keptAll().filter(function (e) { return keptIsFor(e, id); })[0] || null;
    }
    function keptHas(id, st) {
      return keptAll().some(function (e) { return keptIsFor(e, id) && sameText(fromStored(e), st); });
    }
    // Keeps one more set of words; never replaces another set. -> true only when the copy can be
    // read back (the caller leaves the words on the screen otherwise).
    function keptPut(plan, st, refused) {
      if (!F()) return false;
      var id = plan ? plan.id : null, c = copyOf(st);
      if (!keptHas(id, c)) {
        var items = keptAll();
        keptN++;
        items.push({ key: 'k' + now() + '-' + keptN, plan_id: id, base: plan ? (plan.updated_at || null) : null,
          mode: c.mode, sections: c.sections, refused: !!refused, saved_at: iso() });
        keptWrite(items);
      }
      return keptHas(id, c);
    }
    // the kept entry's plan, when this person can still open it from the card
    function keptOpenable(e) {
      if (e.plan_id == null) return null;
      return choices(S.rows, S.me, { tenant: S.tenant, mayActivate: S.mayActivate }).filter(function (r) {
        return String(r.id) === String(e.plan_id);
      })[0] || null;
    }
    function snippet(st) {
      var secs = (st && st.sections) || {}, first = '';
      SECTION_IDS.some(function (k) { first = text(secs[k]).trim(); return !!first; });
      return first.length > 40 ? first.slice(0, 40) + '…' : first;
    }
    function keptLabel(e) {
      var row = keptOpenable(e), sn = snippet(fromStored(e));
      var what = e.plan_id == null ? 'Words for a new plan'
        : (row ? 'Words for: ' + choiceLabel(row) : 'Words for a plan that is gone or that you can no longer open');
      return what + (sn ? ' ("' + sn + '")' : '');
    }
    // what opening a kept entry asks: back into its plan when this person can still change it, the
    // server did not refuse them and the plan is as it was when they were kept (its updated_at is
    // the stored base); a plan that changed since, or whose base is unknown, is not overwritten
    // unseen (BW1). Otherwise a new draft of their own, or discard.
    function unchangedSince(row, base) { return !!base && String(row.updated_at || '') === String(base); }
    function holdFromKept(e, row) {
      var st = fromStored(e) || emptyState();
      if (row && e.refused !== true && mayEdit(row)) {
        var kind = unchangedSince(row, e.base) ? 'kept' : 'kept_changed';
        return { kind: kind, st: st, stash: e.key, plan_id: row.id, base: e.base || null };
      }
      return { kind: 'orphan', st: st, gone: e.plan_id != null, stash: e.key };
    }
    function raiseKept(row) {
      var e = row ? keptForPlan(row.id) : null;
      if (e && !S.holds.length) S.holds.push(holdFromKept(e, row));
    }

    // ── who may do what (a courtesy: the server decides) ──
    function mine(p) { return isMine(p, S.me); }
    function canChange(p) {
      if (!p) return false;
      return p.status === 'active' ? S.mayActivate : (mine(p) || S.mayActivate);
    }
    function readOnly() {
      var p = S.plan;
      if (!p) return false;
      if (p.status === 'active') return !S.mayActivate;            // the owner's to change
      if (!mine(p)) return !(S.mayActivate && S.unlocked === p.id); // another person's draft
      return false;
    }
    function rowsLive() { return liveRows(S.rows, S.tenant); }
    function byId(id) {
      if (id == null) return null;
      return rowsLive().filter(function (r) { return String(r.id) === String(id); })[0] || null;
    }
    function upsertRow(row) {
      if (!isObj(row) || row.id == null) return;
      var found = false;
      S.rows = (S.rows || []).map(function (r) {
        if (isObj(r) && String(r.id) === String(row.id)) { found = true; return row; }
        if (row.status === 'active' && isObj(r) && r.status === 'active') return Object.assign({}, r, { status: 'archived' });
        return r;
      });
      if (!found) S.rows.push(row);
    }
    function dropRow(id) {
      S.rows = (S.rows || []).filter(function (r) { return !(isObj(r) && String(r.id) === String(id)); });
    }

    // ── plan card ──
    function ensureCard() {
      var card = $('bp-plan');
      if (card) return card;
      var body = $('bp-body');
      card = doc.createElement('div');
      card.id = 'bp-plan';
      card.className = 'card';
      if (body && body.parentNode) body.parentNode.insertBefore(card, body);
      return card;
    }

    function statusLine() {
      if (S.archived && !S.plan) return STATUS_WORDS.archived;
      if (!S.plan) return STATUS_WORDS.none;
      return STATUS_WORDS[S.plan.status] || STATUS_WORDS.draft;
    }

    function choiceLabel(r) {
      var who = r.status === 'active' ? 'The plan lenders see' : (mine(r) ? 'My draft' : 'A team member\'s draft');
      var day = text(r.updated_at || r.created_at).slice(0, 10);
      return who + ' · ' + (text(r.title).trim() || DEFAULT_TITLE) + (day ? ' · ' + day : '');
    }

    function holdKind(hd) { return hd.kind === 'orphan' && !hd.gone ? 'unsaved' : hd.kind; }

    function renderCard() {
      var card = ensureCard();
      var p = S.plan, ready = S.server === 'ready';
      var h = '<div class="bp-h"><span class="bp-t">YOUR PLAN</span>' +
        (p && !S.holds.length ? '<span class="bp-src" data-plan-status>' + esc(p.status === 'active' ? 'lenders see this' : p.status) + '</span>' : '') +
        '</div>';
      if (S.holds.length && ready) {
        var hd = S.holds[0], w = HOLD_WORDS[holdKind(hd)];
        h += '<div data-plan-hold="' + esc(hd.kind) + '" style="font-size:12.5px;margin:4px 0 8px">' + esc(w[0]) + '</div>';
        if (!S.mayActivate && hd.kind !== 'conflict' && hd.kind !== 'kept') {
          h += '<div data-plan-visible style="font-size:11.5px;color:var(--dim);margin-bottom:6px">A draft saved to your account can be seen by the account owner.</div>';
        }
        h += '<div class="row-sb" style="gap:8px;flex-wrap:wrap">' +
          '<button class="btn" type="button" data-act="hold-yes">' + esc(w[1]) + '</button>' +
          '<button class="btn" type="button" data-act="hold-no">' + esc(w[2]) + '</button>' +
          (w[3] ? '<button class="btn" type="button" data-act="hold-later">' + esc(w[3]) + '</button>' : '') + '</div>';
      } else {
        h += '<div data-plan-line style="font-size:12.5px;margin:4px 0 8px">' + esc(statusLine()) + '</div>';
        if (readOnly()) {
          h += p.status === 'active'
            ? '<div data-plan-readonly style="font-size:12px;color:var(--mut,#9aa3b2)">Only the account owner can change the plan lenders see. You can start your own draft from it.</div>'
            : '<div data-plan-readonly style="font-size:12px;color:var(--mut,#9aa3b2)">This draft was written by someone else on your team. You can make it the plan lenders see, edit it, or start your own draft from it.</div>';
        }
        if (ready) {
          var ch = choices(S.rows, S.me, { tenant: S.tenant, mayActivate: S.mayActivate });
          var showCh = ch.length > 1 || (ch.length === 1 && !(p && String(p.id) === String(ch[0].id)));
          if (showCh) {
            h += '<div data-plan-choices style="font-size:12px;margin:0 0 8px">Plans in your account: ' + ch.map(function (r) {
              var cur = p && String(p.id) === String(r.id);
              return '<button class="xref" type="button" data-pick="' + esc(r.id) + '"' + (cur ? ' aria-pressed="true" disabled' : '') + '>' + esc(choiceLabel(r)) + '</button>';
            }).join(' ') + '</div>';
          }
          var btns = [];
          if (p && p.status === 'draft' && S.mayActivate) btns.push('<button class="btn" type="button" data-act="activate">Make this the plan lenders see</button>');
          if (p && p.status === 'draft' && readOnly() && S.mayActivate) btns.push('<button class="btn" type="button" data-act="unlock">Edit this draft</button>');
          if (readOnly()) btns.push('<button class="btn" type="button" data-act="fork">Start my own draft</button>');
          if (canChange(p)) btns.push('<button class="btn" type="button" data-act="archive">' + (p.status === 'active' ? 'Archive (lenders stop seeing it)' : 'Archive draft') + '</button>');
          if (canChange(p)) btns.push('<button class="btn" type="button" data-act="delete">Delete plan</button>');
          if (btns.length) h += '<div class="row-sb" style="gap:8px;flex-wrap:wrap">' + btns.join('') + '</div>';
          if (p && p.status === 'draft' && !S.mayActivate) {
            h += '<div data-plan-ask style="font-size:11.5px;color:var(--dim);margin-top:6px">Ask the account owner to make this the plan lenders see.</div>';
          }
          if (!S.mayActivate && (!p || p.status === 'draft')) {
            h += '<div data-plan-visible style="font-size:11.5px;color:var(--dim);margin-top:6px">A draft saved to your account can be seen by the account owner.</div>';
          }
          // drop an existing plan
          var based = basedOnWords(S.source);
          if (based) {
            h += '<div data-plan-based style="font-size:12px;margin-top:8px">' + esc(based) +
                 (readOnly() ? '' : ' <button class="xref" type="button" data-act="unlink">Remove</button>') + '</div>';
          }
          if (!readOnly()) {
            h += '<label data-plan-drop style="display:block;margin-top:8px;font-size:12px;border:1px dashed var(--line,#2a2d3a);border-radius:7px;padding:8px 10px;cursor:pointer">' +
                 'Have a plan already? Drop the file here or choose it. It is kept with your documents and this plan shows what it is based on.' +
                 '<input type="file" data-plan-file style="display:block;margin-top:6px"></label>';
          }
          // unsaved words this device is keeping for a plan the person left, or for a new plan
          var keptItems = keptAll();
          if (keptItems.length) {
            h += '<div data-plan-kept style="font-size:12px;margin-top:8px;color:var(--warn,#f5b84b)">Not saved to your account yet. This device is keeping: ' +
              keptItems.map(function (e) {
                return '<button class="xref" type="button" data-kept="' + esc(e.key) + '">' + esc(keptLabel(e)) + '</button>';
              }).join(' ') + ' Open one to save it or discard it.</div>';
          }
        }
      }
      if (S.note) h += '<div data-plan-note style="font-size:12px;margin-top:8px;color:var(--warn,#f5b84b)">' + esc(S.note) + '</div>';
      card.innerHTML = h;
      card.querySelectorAll('[data-act]').forEach(function (b) {
        b.addEventListener('click', function () { act(b.getAttribute('data-act')); });
      });
      card.querySelectorAll('[data-pick]').forEach(function (b) {
        b.addEventListener('click', function () { act('pick', b.getAttribute('data-pick')); });
      });
      card.querySelectorAll('[data-kept]').forEach(function (b) {
        b.addEventListener('click', function () { act('kept', b.getAttribute('data-kept')); });
      });
      var file = card.querySelector('[data-plan-file]');
      if (file) file.addEventListener('change', function () { if (file.files && file.files[0]) dropFile(file.files[0]); });
      var drop = card.querySelector('[data-plan-drop]');
      if (drop) {
        drop.addEventListener('dragover', function (e) { if (e.preventDefault) e.preventDefault(); });
        drop.addEventListener('drop', function (e) {
          if (e.preventDefault) e.preventDefault();
          var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
          if (f) dropFile(f);
        });
      }
    }

    function updateBadge(saved) {
      var el = $('bp-persist'); if (!el) return;
      var ok = false, words;
      if (S.server === 'ready' && S.holds.length) words = 'not in your account yet';
      else if (S.server === 'ready' && (S.saveFailed || S.refused || S.saveErr)) words = 'not saved to your account yet: kept on this device';
      else if (S.server === 'ready' && saved) { words = '✓ saved to your account'; ok = true; }
      else if (S.server === 'ready') words = readOnly() ? 'view only' : 'signed in: your edits save to your account';
      else words = 'kept on this device';
      el.textContent = words;
      el.style.color = ok ? 'var(--ok,#4ade80)' : 'var(--mut,#9aa3b2)';
    }

    function renderSections() {
      var held = S.holds.length && S.server === 'ready';
      var view = held ? S.holds[0].st : S.st;
      var m = view.mode, p = view.sections || {}, ro = readOnly() || !!held || !samePerson();
      var seg = $('bp-seg');
      if (seg) seg.querySelectorAll('[data-mode]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-mode') === m); });
      var note = $('bp-mode-note');
      if (note) {
        note.innerHTML = (m === 'auto')
          ? '<b>Employee mode.</b> Automatic updates are not connected yet, so Quinn has not written anything. Switch to Manual to write your plan now; your text is kept.'
          : '<b>Manual mode.</b> You write each section and it stays exactly as you leave it. <b>It will not auto-update.</b>';
      }
      var resync = $('bp-resync'); if (resync) resync.style.display = 'none';
      var body = $('bp-body'); if (!body) return;
      body.innerHTML = SECTIONS.map(function (s) {
        var id = s[0], val = p[id] != null ? String(p[id]) : '';
        var inner;
        if (m === 'auto') inner = '<div class="bp-auto"><span style="color:var(--dim)">Quinn hasn&#39;t written this yet.</span></div>';
        else inner = '<textarea class="bp-ta" rows="3" data-sec="' + esc(id) + '" placeholder="' + esc(s[3]) + '"' + (ro ? ' readonly' : '') + '>' + esc(val) + '</textarea>';
        return '<div class="card bp-sec"><div class="bp-h"><span class="bp-t">' + esc(s[1]) + '</span>' +
          (m === 'auto' ? '<span class="bp-src">🔄 ' + esc(s[2]) + '</span>' : '<span class="bp-src">✍️ manual</span>') + '</div>' + inner + '</div>';
      }).join('');
      if (m === 'manual' && !ro) {
        body.querySelectorAll('textarea[data-sec]').forEach(function (ta) {
          ta.addEventListener('input', function () {
            if (!samePerson()) { lockForOther(); return; }   // nowhere of this person's to keep it (BW2)
            S.st.sections[ta.getAttribute('data-sec')] = ta.value;
            changed();
          });
        });
      }
    }
    // The person the screen opened for is no longer the one signed in: what is typed now could be
    // kept nowhere of theirs, so typing stops and the card says so (BW2). The words on the screen
    // are the ones already kept for them.
    var SIGNED_OUT_WORDS = 'You are no longer signed in here, so nothing more typed on this screen can be kept. Sign in again to keep writing; the words you typed before are kept on this device for you.';
    function lockForOther() {
      if (timer) { win.clearTimeout(timer); timer = null; }
      S.note = SIGNED_OUT_WORDS;
      render(false);
    }

    // The same person signed back in without a reload (the board keeps the page): the lock lifts
    // on the next render, and a sign-in in another window or the board around it re-renders (RB2)
    function releaseLock() {
      if (S.note === SIGNED_OUT_WORDS && samePerson()) { S.note = ''; return true; }
      return false;
    }
    function render(saved) { releaseLock(); renderCard(); renderSections(); updateBadge(saved); }
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('storage', function (e) {
        var k = e && e.key;
        if (k && k !== 'fl_auth_token' && k !== 'fl_auth_email') return;
        if (S.note === SIGNED_OUT_WORDS && samePerson()) render(false);
      });
    }

    // ── saving ──
    function changed() {
      if (!samePerson()) { lockForOther(); return; }
      dirty = true; edits++;
      localWrite(true);
      if (timer) { win.clearTimeout(timer); timer = null; }
      var wait = Math.max(SAVE_DEBOUNCE_MS, S.retryAt - now());
      if (S.server === 'ready') {
        timer = win.setTimeout(function () { timer = null; save(); }, wait);
      } else if (S.server === 'offline') {
        // the account could not take plans: try again once the wait is over
        timer = win.setTimeout(function () { timer = null; connect(false); }, wait);
      }
      updateBadge(false);
    }

    function noteProblem(r, verb) {
      var pr = saveProblem(r, verb);
      S.note = pr.words;
      if (pr.offline) { S.saveFailed = true; S.retryAt = now() + RETRY_MS; }
      return pr;
    }

    // The plan a save was for is gone (deleted or archived elsewhere): the words typed here are
    // kept and the person decides whether they become a new draft.
    function planGone(target) {
      writeDevice(true);                     // with the gone plan's id, so a reload asks the same
      dropRow(target.id);
      S.holds.unshift({ kind: 'orphan', st: copyOf(S.st), gone: true });
      S.plan = null; S.source = null; S.unlocked = null; S.st = emptyState();
      S.note = 'That plan was deleted or archived somewhere else.';
      S.saveFailed = false; S.retryAt = 0; S.refused = false; S.saveErr = false;   // the account answered; the words wait in the hold
      dirty = false;
      render(false);
    }

    // the account answered a write that did not ask to archive with an archived plan: it was
    // archived somewhere else, and nobody sees words saved into it
    function archivedElsewhere(r, askedStatus) {
      return !askedStatus && r && r.ok && isObj(r.data) && r.data.status === 'archived';
    }

    // Words on the screen that the account has not taken yet: of the open plan, or of a new plan
    // not created yet (V2-1). Leaving them (a switch to another plan) keeps them on this device
    // first; only the "save as a new draft" press waits while the account cannot be reached.
    var UNSAVED_WORDS = 'Your last changes are not saved to your account yet, so this plan stays open. Try again when you are connected.';
    var REFUSED_WORDS = 'You do not have permission to save this plan. Your words are kept on this device.';
    function unsavedHere() {
      if (readOnly()) return false;
      if (!(dirty || S.saveFailed || S.refused)) return false;
      return S.plan ? !sameText(S.st, fromPlan(S.plan)) : anyText(S.st);
    }
    function cleanSlate() {
      if (timer) { win.clearTimeout(timer); timer = null; }
      dirty = false; S.saveFailed = false; S.retryAt = 0; S.refused = false; S.saveErr = false;
    }
    // the unsaved words leave the screen: kept on this device first. -> false when they could not
    // be kept (the caller then leaves them where they are)
    function keepUnsaved() {
      if (!keptPut(S.plan, S.st, S.refused)) return false;
      cleanSlate();
      return true;
    }
    function leftWords(wasNew, wasRefused) {
      if (wasRefused) return 'You do not have permission to save the plan you just left. The words you typed there are kept on this device and listed on this card.';
      if (wasNew) return 'The words you typed for a new plan are not saved to your account yet. They are kept on this device and listed on this card.';
      return 'The words you typed in the plan you just left are not saved to your account yet. They are kept on this device and listed on this card.';
    }

    // one plan write at a time; edits made meanwhile are saved right after it
    function save(force) {
      if (S.server !== 'ready' || readOnly()) return Promise.resolve(false);
      if (saving) return saving;            // its answer re-saves if the text changed meanwhile
      if (!force && !dirty && S.plan) return Promise.resolve(true);
      var p = serial(function () {
        if (S.server !== 'ready' || readOnly()) return false;
        dirty = false;
        var target = S.plan, sent = edits;
        var body = toPayload(S.st, target);  // built now, from the newest plan row
        var req = target ? api.update(target.id, body) : api.create(Object.assign({ status: 'draft' }, body));
        return req.then(function (r) {
          if (target && archivedElsewhere(r, false)) { planGone(target); return false; }
          if (r && r.ok && isObj(r.data)) {
            S.plan = r.data; upsertRow(r.data);
            S.archived = false; S.note = ''; S.saveFailed = false; S.retryAt = 0; S.refused = false;
            S.saveErr = false;
            if (!dirty) localWrite(false);
            return true;
          }
          if (target && r && r.status === 404) { planGone(target); return false; }
          noteProblem(r, 'save'); dirty = true; S.saveErr = true;   // the badge stays truthful (B7)
          // refused for good (V2-2): said plainly; the words stay on this device and the person
          // can open another plan (the refused words are not sent again unless they change)
          S.refused = !!r && r.status === 403;
          if (S.refused) { S.note = REFUSED_WORDS; refusedAt = sent; }
          localWrite(true);
          return false;
        });
      }).then(function (v) {
        saving = null;
        renderCard(); updateBadge(v === true);
        if (v === true && dirty) return save();
        return v;
      });
      saving = p;
      return p;
    }

    function flushSave() {
      if (timer) { win.clearTimeout(timer); timer = null; }
      var s = (dirty || saving) ? save() : Promise.resolve(true);
      return s.then(function (v) { return chain.then(function () { return v; }); });
    }
    // Before the words on the screen are left: save them, except words the server just refused
    // for good and that have not changed since (sending them again changes nothing, V2-2).
    function settleOpen() {
      if (S.refused && refusedAt === edits && !saving && !timer) return chain.then(function () { return false; });
      return flushSave();
    }

    function loadSource() {
      var plan = S.plan;
      var id = plan && isObj(plan.details) ? plan.details.source_document_id : null;
      if (!plan || !id) { S.source = null; return Promise.resolve(); }
      return api.source(plan.id).then(function (r) {
        if (S.plan !== plan && !(S.plan && String(S.plan.id) === String(plan.id))) return;
        S.source = (r && r.ok) ? r.data : null;
        renderCard();
      });
    }

    // ── actions ──
    // makePatch(row) builds the body when the write's turn comes, from the newest plan row
    function patchPlan(makePatch, verb) {
      if (!S.plan) return Promise.resolve(false);
      if (timer) { win.clearTimeout(timer); timer = null; }
      if (dirty && !saving) save();         // the text typed so far goes first
      return serial(function () {
        var target = S.plan;
        if (!target) return false;
        var patch = makePatch(target);
        return api.update(target.id, patch).then(function (r) {
          if (archivedElsewhere(r, isObj(patch) && patch.status)) { planGone(target); return false; }
          if (r && r.ok && isObj(r.data)) {
            S.plan = r.data; upsertRow(r.data); S.note = '';
            if (!dirty) localWrite(false);
            return true;
          }
          noteProblem(r, verb); return false;
        });
      });
    }
    function withSource(id) {
      return function (row) { return { details: Object.assign({}, (row && row.details) || {}, { source_document_id: id }) }; };
    }

    function act(what, arg) {
      if (S.busy) return Promise.resolve(false);
      S.busy = true;
      var done = function (v) { S.busy = false; render(v === true); return v; };
      if (what === 'hold-yes' || what === 'hold-no') return resolveHold(what === 'hold-yes').then(done);
      if (what === 'hold-later') {
        // "Not now" on kept words: they stay listed on the card; the plan shows as the account has it
        var hl = S.holds[0];
        if (hl && hl.stash && (HOLD_WORDS[holdKind(hl)] || [])[3]) S.holds.shift();
        return Promise.resolve(done(false));
      }
      if (what === 'pick') return choose(arg).then(done);
      if (what === 'kept') return openKept(arg).then(done);
      if (what === 'unlock') { if (S.plan) S.unlocked = S.plan.id; return Promise.resolve(done(false)); }
      if (what === 'activate') return patchPlan(function () { return { status: 'active' }; }, 'activate').then(done);
      if (what === 'archive') {
        return patchPlan(function () { return { status: 'archived' }; }, 'archive').then(function (okd) {
          if (okd) {
            // words the account would not take before the archive stay on this device
            var keptNote = (unsavedHere() && keepUnsaved())
              ? 'The last words you typed in the archived plan were not saved to your account. They are kept on this device and listed on this card.' : '';
            S.plan = null; S.archived = true; S.source = null; S.unlocked = null;
            cleanSlate();
            S.st = emptyState(); localWrite(false);
            if (keptNote) S.note = keptNote;
          }
          return done(okd);
        });
      }
      if (what === 'delete') {
        var yes = typeof win.confirm === 'function' ? win.confirm('Delete this plan for good? This cannot be undone.') : false;
        if (!yes || !S.plan) return Promise.resolve(done(false));
        if (timer) { win.clearTimeout(timer); timer = null; }
        // no follow-up save races the DELETE; if the DELETE fails, words the account had not taken
        // are unsaved again, so a later switch keeps them instead of dropping them (BW3)
        var wasDirty = dirty;
        dirty = false;
        var gone = S.plan;
        return serial(function () { return api.del(gone.id); }).then(function (r) {
          if (r && r.ok) {
            dropRow(gone.id);
            S.plan = null; S.source = null; S.unlocked = null; S.st = emptyState(); S.note = 'Plan deleted.';
            cleanSlate();
            localWrite(false); return done(false);
          }
          if (wasDirty) dirty = true;
          noteProblem(r, 'delete'); return done(false);
        });
      }
      if (what === 'fork') {
        // the caller's own draft, starting from the words of the plan they can only read
        var body = Object.assign({ status: 'draft' }, toPayload(S.st, null));
        var src = S.plan && S.plan.details && S.plan.details.source_document_id;
        // the "Based on" file is carried only when this person can open it (else the server refuses)
        if (src && S.source && S.source.state === 'attached') body.details.source_document_id = src;
        body.title = 'My draft';
        return serial(function () { return api.create(body); }).then(function (r) {
          if (r && r.ok && isObj(r.data)) {
            S.plan = r.data; upsertRow(r.data); S.unlocked = null; S.note = '';
            writePick(r.data.id); localWrite(false);
            return loadSource().then(function () { return done(true); });
          }
          noteProblem(r, 'save'); return done(false);
        });
      }
      if (what === 'unlink') {
        return patchPlan(withSource(null), 'save').then(function (okd) {
          if (okd) S.source = null;
          return done(okd);
        });
      }
      return Promise.resolve(done(false));
    }

    // Switch the card to another plan this person may open. The switch is never refused for
    // unsaved words and never drops them: words the account has not taken (a failed save, a save
    // refused for good, a new plan whose first save failed) are kept on this device for their
    // plan, the card says so, and lists them to be opened again (V1-1, V2-1, V2-2).
    function choose(id) {
      if (!byId(id)) return Promise.resolve(false);
      return settleOpen().then(function () {
        if (S.holds.length) return false;   // the plan went away meanwhile: its words are asked about first
        var row = byId(id);
        if (!row) return false;
        var note = '';
        if (unsavedHere()) {
          var wasNew = !S.plan, wasRefused = S.refused;
          if (!keepUnsaved()) { S.note = UNSAVED_WORDS; return false; }   // nowhere to keep them: they stay
          note = leftWords(wasNew, wasRefused);
        }
        cleanSlate();
        S.plan = row; S.st = fromPlan(row); S.unlocked = null; S.source = null; S.archived = false; S.note = note;
        writePick(row.id); localWrite(false);
        raiseKept(row);                     // words kept for the plan that opens are asked about at once
        return loadSource().then(function () { return false; });
      });
    }

    // open one set of kept words from the card
    function openKept(key) {
      var e = keptGet(key);
      if (!e || S.holds.length) return Promise.resolve(false);
      var row = keptOpenable(e);
      if (row && !(S.plan && String(S.plan.id) === String(row.id))) return choose(row.id);
      if (row) {
        // their plan is the open one: its own unsaved words are settled first
        return settleOpen().then(function () {
          if (S.holds.length) return false;
          if (unsavedHere()) { S.note = S.refused ? REFUSED_WORDS : UNSAVED_WORDS; return false; }
          var again = keptGet(key);
          if (again) S.holds.push(holdFromKept(again, row));
          return false;
        });
      }
      S.holds.push(holdFromKept(e, null));   // a new plan's words, or words whose plan is gone
      return Promise.resolve(false);
    }

    function resolveHold(yes) {
      var hd = S.holds[0];
      if (!hd) return Promise.resolve(false);
      if (hd.kind === 'conflict') {
        S.holds.shift();
        if (yes) { S.st = copyOf(hd.st); dirty = true; return save(true); }
        S.st = fromPlan(S.plan); writeDevice(false);
        return Promise.resolve(false);
      }
      if (!yes && hd.kind === 'earlier') { S.holds.shift(); return Promise.resolve(false); }   // asked again next visit
      if (hd.kind === 'kept' && !(S.plan && String(S.plan.id) === String(hd.plan_id))) {
        S.holds.shift();                      // not this plan's words: they stay listed on the card
        return Promise.resolve(false);
      }
      if (!yes) {
        var sure = typeof win.confirm === 'function' ? win.confirm('Discard these words? They cannot be brought back.') : false;
        if (!sure) return Promise.resolve(false);
        S.holds.shift();
        if (hd.stash) keptDrop(hd.stash);     // kept words: the open plan's device copy is not theirs
        else if (S.plan && !readOnly()) writeDevice(false); else clearDevice();
        return Promise.resolve(false);
      }
      if (hd.kind === 'kept') {
        // kept words go back into their plan (the open one) and are saved, but only once the
        // account confirms the plan is still as it was when they were kept: the list read may be
        // old, and the save itself would overwrite whatever the plan holds now (BW1)
        if (unsavedHere()) { S.note = S.refused ? REFUSED_WORDS : UNSAVED_WORDS; return Promise.resolve(false); }
        var planNow = S.plan;
        return api.get(planNow.id).then(function (r) {
          if (S.holds[0] !== hd || S.plan !== planNow) return false;   // something else happened meanwhile
          var fresh = r && r.ok && isObj(r.data) ? r.data : null;
          if (!fresh && !(r && r.status === 404)) {
            S.note = 'Your account could not be checked just now, so the words were not put back. They are still kept on this device. Try again in a moment.';
            return false;
          }
          if (!fresh || !(fresh.status === 'active' || fresh.status === 'draft') || !mayEdit(fresh)) {
            // the plan is gone, archived, or no longer this person's to change: a new draft or discard
            if (fresh) upsertRow(fresh); else dropRow(planNow.id);
            S.holds[0] = { kind: 'orphan', st: hd.st, gone: true, stash: hd.stash };
            S.plan = null; S.source = null; S.unlocked = null; S.st = emptyState();
            return false;
          }
          if (!unchangedSince(fresh, hd.base)) {
            S.plan = fresh; upsertRow(fresh); S.st = fromPlan(fresh); localWrite(false);
            S.holds[0] = { kind: 'kept_changed', st: hd.st, stash: hd.stash, plan_id: fresh.id, base: hd.base };
            return false;
          }
          S.holds.shift();
          if (!mine(S.plan) && S.mayActivate) S.unlocked = S.plan.id;   // a team member's draft he was editing
          S.st = copyOf(hd.st); dirty = true; edits++;
          writeDevice(true);                    // from here on the device copy carries them for this plan
          if (deviceHas(hd.st, S.plan.id)) keptDrop(hd.stash);
          return save(true).then(function (okd) {
            if (okd) keptDrop(hd.stash);
            return okd;
          });
        });
      }
      // The words become a new draft of this person's own. Unsaved words on the screen are saved
      // first. While the account cannot be reached the open plan stays open (V1-1); words the
      // server refused for good, and a new plan's unsaved words, are kept on this device instead,
      // so nobody is stuck and nothing is replaced (V2-1, V2-2).
      return settleOpen().then(function () {
        if (S.holds[0] !== hd) return false;   // the open plan went away meanwhile: asked about first
        var note = '';
        if (unsavedHere()) {
          var wasNew = !S.plan, wasRefused = S.refused;
          if (!wasNew && !wasRefused) { S.note = UNSAVED_WORDS; return false; }
          if (!keepUnsaved()) { S.note = UNSAVED_WORDS; return false; }
          note = leftWords(wasNew, wasRefused);
        }
        S.holds.shift();
        cleanSlate();
        S.plan = null; S.source = null; S.unlocked = null; S.archived = false;
        S.st = copyOf(hd.st); dirty = true;
        return save(true).then(function (okd) {
          if (okd && S.plan) {
            writePick(S.plan.id);
            if (hd.kind === 'earlier' || hd.alsoEarlier) markEarlierMoved();
          }
          // kept words leave their own copy once the account, or the device copy, has them
          if (hd.stash && (okd || deviceHas(hd.st, null))) keptDrop(hd.stash);
          if (note && okd) S.note = note;
          return okd;
        });
      });
    }

    function dropFile(file) {
      if (S.server !== 'ready' || readOnly() || S.holds.length) return Promise.resolve(false);
      S.note = 'Uploading ' + String(file && file.name || 'the file') + '…';
      renderCard();
      return api.uploadSource(file).then(function (up) {
        if (!(up && up.ok && isObj(up.data) && up.data.id)) {
          var st = up ? up.status : 0;
          S.note = st === 403 ? (serverWords(up) || 'You are not allowed to upload this file.')
            : st === 413 ? 'That file is too large to upload.'
            : (st === 0 ? saveProblem(up, 'upload').words : 'The file could not be uploaded, so the plan was not changed.');
          renderCard();
          return false;
        }
        var docId = String(up.data.id);
        var ensure = S.plan ? Promise.resolve(true) : save(true);   // a draft to hold it
        return ensure.then(function () {
          if (!S.plan) { renderCard(); return false; }
          return patchPlan(withSource(docId), 'save').then(function (okd) {
            if (!okd) { renderCard(); return false; }
            return loadSource().then(function () { render(true); return true; });
          });
        });
      });
    }

    // ── wiring the screen's own controls ──
    var segEl = $('bp-seg');
    if (segEl) {
      segEl.querySelectorAll('[data-mode]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (readOnly() || (S.holds.length && S.server === 'ready')) return;
          if (!samePerson()) { lockForOther(); return; }
          S.st.mode = b.getAttribute('data-mode') === 'auto' ? 'auto' : 'manual';
          renderSections(); changed();
        });
      });
    }
    var lender = $('bp-to-lender');
    if (lender) {
      lender.addEventListener('click', function () {
        // W6-INT RB-3: to the board's own origin, like every other tile message (W6-08), never '*'
        function ownOrigin(){ var o = window.location && window.location.origin; return (o && o !== 'null') ? o : '/'; }
        var open = function () {
          try { if (win.parent && win.parent !== win) win.parent.postMessage({ type: 'tcc:open-layer', layer: 'lender-packet' }, ownOrigin()); } catch (e) {}
        };
        if (window.FLState && FLState.flush) FLState.flush();
        flushSave().then(open, open);
      });
    }
    if (win.addEventListener) {
      win.addEventListener('pagehide', function () { flushSave(); if (window.FLState && FLState.flush) FLState.flush(); });
      // the connection is back: take what waited on this device to the account
      win.addEventListener('online', function () {
        if (S.server === 'offline') connect(false);
        else if (S.server === 'ready' && S.saveFailed && dirty) save();
      });
    }

    // ── first paint: this person's own copy (the device copy of the account plan, else notes) ──
    var dev0 = lsGet(DRAFT_KEY);
    if (isObj(dev0) && isObj(dev0.sections)) {
      // words typed before the account answers still belong to the device copy's plan
      S.slot = 'new'; S.st = fromStored(dev0) || emptyState();
      S.offlineCtx = { plan_id: dev0.plan_id == null ? null : dev0.plan_id, base: dev0.base || null };
    }
    else { var old0 = fromStored(lsGet(PLAN_KEY), null); if (old0 && !(lsGet(PLAN_KEY) || {}).moved_to_plan) S.st = old0; }
    render(false);

    // The earlier screen's copies: this device's (read BEFORE FLState.load, which mirrors the
    // account's row over it) and the account's tile-state row. -> {local, answer}
    function loadEarlier() {
      var local = lsGet(PLAN_KEY);
      var f = F();
      var load = (f && f.load)
        ? Promise.resolve().then(function () { return f.load(STATE_KEY, PLAN_KEY); }).then(null, function () { return null; })
        : Promise.resolve(null);
      return load.then(function (lr) { return { local: local, answer: lr }; });
    }
    // The earlier text not yet moved into the account (null otherwise). Notes typed on this screen
    // in this visit (the old way, while the account could not take plans) are the newest of all.
    function earlierFrom(e) {
      if (S.slot === 'old' && oldTyped) return anyText(S.st) ? copyOf(S.st) : null;
      var v = pickEarlier(e && e.answer, e && e.local);
      if (!isObj(v) || v.moved_to_plan === true) return null;
      var st = fromStored(v, legacyMode());
      return (st && anyText(st)) ? st : null;
    }

    function mayEdit(row) {
      if (!row) return false;
      return row.status === 'active' ? S.mayActivate : (mine(row) || S.mayActivate);
    }

    // The list answered. Decide what the screen opens, without dropping anything typed earlier:
    //   - words this device holds for an account plan (pending) go to that plan by themselves when
    //     the plan has not changed since they were typed; otherwise the person decides;
    //   - the earlier screen's text is offered, never moved without the person's press.
    function reconcile(rows) {
      return loadEarlier().then(function (e) {
        // From here on everything is synchronous, so words typed while the answers were on their
        // way (kept in the device copy or the notes) are part of the decision.
        var early = earlierFrom(e);
        if (timer) { win.clearTimeout(timer); timer = null; }
        S.server = 'ready'; S.slot = 'new'; S.offlineCtx = null; S.note = '';
        S.saveFailed = false; S.retryAt = 0; S.refused = false; S.saveErr = false; S.rows = rows; dirty = false;
        var dev = lsGet(DRAFT_KEY);
        var pend = (isObj(dev) && dev.pending === true) ? fromStored(dev) : null;
        var holds = [], target = null, push = false, unlock = false;
        if (pend) {
          var row = byId(dev.plan_id);
          // words typed for a first draft whose answer never came back: the draft may be there
          var landed = dev.plan_id == null ? rowsLive().filter(function (r) {
            return mine(r) && sameText(pend, fromPlan(r));
          })[0] : null;
          if (row && mayEdit(row)) {
            target = row;
            if (sameText(pend, fromPlan(row))) { /* the account already has them */ }
            else if (String(row.updated_at || '') === String(dev.base || '')) push = true;
            else holds.push({ kind: 'conflict', st: pend });
            // another person's draft: the owner had unlocked it when these words were typed
            unlock = (push || holds.length > 0) && !mine(row);
          } else if (landed) {
            target = landed;                 // already saved: nothing to ask, nothing to send
          } else if (anyText(pend)) {
            holds.push({ kind: 'orphan', st: pend, gone: dev.plan_id != null });
          }
        }
        if (!target) {
          target = pickPlan(S.rows, S.me, { tenant: S.tenant, mayActivate: S.mayActivate, preferId: lsGet(PICK_KEY) });
        }
        var markOnPush = false;
        if (early) {
          var dup = holds.filter(function (h) { return h.kind === 'orphan' && sameText(h.st, early); })[0];
          if (dup) dup.alsoEarlier = true;
          else if (push && sameText(pend, early)) markOnPush = true;
          else holds.push({ kind: 'earlier', st: early });
        }
        // Kept words (the person left their plan before the account took them): a set the device
        // copy, a hold or the account already carries is not kept twice; every other set stays.
        var keptBefore = keptAll();
        var keptNow = keptBefore.filter(function (e) {
          var st = fromStored(e);
          if (!st) return false;
          if (pend && sameText(st, pend) && keptIsFor(e, dev.plan_id)) return false;
          if (e.plan_id == null) {
            if (!anyText(st)) return false;
            if (holds.some(function (h) { return h.kind === 'orphan' && sameText(h.st, st); })) return false;
            return !rowsLive().some(function (r) { return mine(r) && sameText(st, fromPlan(r)); });
          }
          var krow = byId(e.plan_id);
          return krow ? !sameText(st, fromPlan(krow)) : anyText(st);
        });
        if (keptNow.length !== keptBefore.length) keptWrite(keptNow);
        S.plan = target; S.unlocked = unlock ? target.id : null; S.source = null; S.archived = false;
        S.holds = holds;
        // words kept for the plan that opens are asked about at once (before the earlier notes),
        // unless this device's own pending words for it are being settled; then they stay listed
        if (target && !push && !deviceHeld()) {
          var ke = keptForPlan(target.id);
          if (ke) S.holds.unshift(holdFromKept(ke, target));
        }
        S.st = push ? copyOf(pend) : (target ? fromPlan(target) : emptyState());
        if (!push && !deviceHeld()) localWrite(false);
        render(false);
        return loadSource().then(function () {
          if (!push) return;
          dirty = true;
          return save(true).then(function (okd) { if (okd && markOnPush) markEarlierMoved(); });
        });
      });
    }

    // The account cannot take plans. On the first load the screen shows this person's own copy
    // (the device copy of an account plan when there is one, else the earlier notes, which are
    // then kept the old way); a failed retry keeps whatever is on the screen.
    function goOffline(words, first) {
      S.server = 'offline'; S.note = words; S.retryAt = now() + RETRY_MS;
      if (!first) { render(false); return Promise.resolve(); }
      var dev = lsGet(DRAFT_KEY);
      if (isObj(dev) && isObj(dev.sections) && (dev.plan_id != null || dev.pending === true)) {
        S.slot = 'new'; S.offlineCtx = { plan_id: dev.plan_id, base: dev.base || null };
        if (!edits) S.st = fromStored(dev) || emptyState();
        render(false); return Promise.resolve();
      }
      S.slot = 'old';
      var typed = edits;
      var local = lsGet(PLAN_KEY);
      var f = F();
      var load = (f && f.load)
        ? Promise.resolve().then(function () { return f.load(STATE_KEY, PLAN_KEY); }).then(null, function () { return null; })
        : Promise.resolve(null);
      return load.then(function (lr) {
        var v = pickEarlier(lr, local);
        if (edits === typed) S.st = (isObj(v) && v.moved_to_plan !== true && fromStored(v, legacyMode())) || S.st;
        render(false);
      });
    }

    function roleRead() {
      if (!window.flMe || !flMe.read) return Promise.resolve(null);
      return flMe.read().then(function (r) { return (r && r.ok && isObj(r.data)) ? r.data : null; }, function () { return null; });
    }

    function connect(first) {
      if (connecting) return connecting;
      connecting = Promise.all([roleRead(), api.list()]).then(function (res) {
        var me = res[0], r = res[1];
        if (me) {
          S.me = me.user_id || null;
          S.tenant = (typeof me.tenant_id === 'string' && me.tenant_id) ? me.tenant_id : null;
          S.mayActivate = !!S.tenant && (me.role === 'genesis' || me.is_genesis === true || me.role === 'owner');
        }
        if (!(r && r.ok && Array.isArray(r.data))) return goOffline(saveProblem(r, 'list').words, first);
        if (!me) return goOffline('Can\'t check who is signed in right now. Your text is kept on this device.', first);
        // the platform account outside a company sees every company's plans: it edits none of them here
        if (!S.tenant) return goOffline('This sign-in isn\'t part of one company, so there is no business plan to edit here. Your text is kept on this device.', first);
        return reconcile(r.data);
      }).then(function () { connecting = null; return S; }, function () { connecting = null; return S; });
      return connecting;
    }

    var ready = connect(true);

    return {
      ready: ready,
      state: function () { return S; },
      save: save,
      flush: flushSave,
      act: act,
      dropFile: dropFile,
      reconnect: function () { return connect(false); },
    };
  }

  window.FLPlanScreen = { mount: mount };
})();
