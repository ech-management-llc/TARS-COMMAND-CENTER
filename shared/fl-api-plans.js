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
     pickPlan(rows, me) -> the plan to show: the active one, else my newest draft, else the
                       newest draft; archived plans are never picked
     saveProblem(r, verb) -> {words, offline}  plain words for a failed call
     basedOnWords(src) -> the "Based on" line for GET /api/business-plans/{id}/source

   window.FLPlanScreen.mount() — takes over the Business Plan screen's existing elements
   (#bp-seg, #bp-persist, #bp-mode-note, #bp-body, #bp-to-lender) and adds a plan card above the
   sections: what status the plan is in, the owner's "Make this the plan lenders see" control,
   archive, delete (with a confirm), and "Drop an existing plan" (the file is uploaded through
   flDocuments and its id stored as details.source_document_id; the "Based on" row reads it back).

   WHO MAY DO WHAT IS DECIDED BY THE SERVER. The owner-only controls are hidden from a member as a
   courtesy; the API refuses a member's activation (403) whatever the screen shows, and the screen
   repeats the server's own sentence when it does.

   HONEST WHEN THE SERVER CANNOT SAVE. A 404 on the plan routes (an API older than batch 5), a 503
   (the database update not applied), no session or no answer: the screen says so in plain words
   and keeps the text in this person's own browser copy (FLState, TD-264), the same copy the screen
   used before this file. Nothing is shown as saved to the account unless the server said so.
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

  function stamp(r) { var t = Date.parse((r && (r.updated_at || r.created_at)) || ''); return isNaN(t) ? 0 : t; }

  function pickPlan(rows, me) {
    if (!Array.isArray(rows)) return null;
    var live = rows.filter(function (r) { return isObj(r) && r.id != null && (r.status === 'active' || r.status === 'draft'); });
    live.sort(function (a, b) { return stamp(b) - stamp(a); });   // newest first (the server's order too)
    var active = live.filter(function (r) { return r.status === 'active'; })[0];
    if (active) return active;
    var mine = me ? live.filter(function (r) { return String(r.created_by) === String(me); })[0] : null;
    return mine || live[0] || null;
  }

  function serverWords(r) {
    var d = r && r.data && r.data.detail;
    return (typeof d === 'string' && d.trim()) ? d.trim() : '';
  }

  // Plain words for a failed call. offline = true when the text should be kept on this device
  // because the account cannot take it (the screen then saves to the browser copy).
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

  window.FLPlanModel = {
    SECTIONS: SECTIONS, DETAIL_IDS: DETAIL_IDS, STATUS_WORDS: STATUS_WORDS,
    fromPlan: fromPlan, toPayload: toPayload, pickPlan: pickPlan,
    saveProblem: saveProblem, basedOnWords: basedOnWords, emptyState: emptyState,
  };

  // ── the screen ───────────────────────────────────────────────────────────────────────────

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var STATE_KEY = 'business_plan', PLAN_KEY = 'fl_business_plan_v1';
  var SAVE_DEBOUNCE_MS = 900;

  function mount(opts) {
    opts = opts || {};
    var doc = opts.document || document;
    var win = opts.window || window;
    var api = window.flBusinessPlans;
    function $(id) { return doc.getElementById(id); }

    var S = {
      st: emptyState(),
      plan: null,            // the server row being edited, or null (nothing saved to the account yet)
      server: 'unknown',     // 'ready' | 'offline' (cannot save to the account) | 'unknown'
      mayActivate: false,    // owner or the platform account (a courtesy: the server decides)
      me: null,
      note: '',              // the last plain-words message for the plan card
      archived: false,       // the plan was just archived (status line says so)
      source: null,          // GET .../source answer for the current plan
      busy: false,
    };
    var timer = null, saving = null, dirty = false;

    // ── browser copy (this person's, TD-264) ──
    function localRead() {
      if (window.FLState && FLState.local) return FLState.local(PLAN_KEY);
      return null;
    }
    // While the account takes the plan, the device copy is marked moved_to_plan: it mirrors the
    // account's plan and is never carried into a new draft (a plan archived or deleted on another
    // device must not come back from this one). Text typed while the account cannot take it is
    // saved the old way (tile-state, unmarked) and becomes the account's first draft later.
    function localWrite() {
      if (!window.FLState) return;
      if (S.server === 'offline' && FLState.save) FLState.save(STATE_KEY, PLAN_KEY, S.st);  // the old path: tile-state
      else if (FLState.setLocal) FLState.setLocal(PLAN_KEY, { mode: S.st.mode, sections: S.st.sections, moved_to_plan: true });
    }
    function anyText(st) {
      var secs = (st && st.sections) || {};
      return Object.keys(secs).some(function (k) { return text(secs[k]).trim(); });
    }
    function asState(v) {
      return (isObj(v) && isObj(v.sections)) ? { mode: v.mode === 'auto' ? 'auto' : 'manual', sections: v.sections } : null;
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

    function readOnly() {
      // the active plan is the owner's to change: a member sees it but cannot edit it
      return !!(S.plan && S.plan.status === 'active' && !S.mayActivate);
    }

    function renderCard() {
      var card = ensureCard();
      var p = S.plan, ready = S.server === 'ready';
      var h = '<div class="bp-h"><span class="bp-t">YOUR PLAN</span>' +
        (p ? '<span class="bp-src" data-plan-status>' + esc(p.status === 'active' ? 'lenders see this' : p.status) + '</span>' : '') +
        '</div>';
      h += '<div data-plan-line style="font-size:12.5px;margin:4px 0 8px">' + esc(statusLine()) + '</div>';
      if (readOnly()) {
        h += '<div data-plan-readonly style="font-size:12px;color:var(--mut,#9aa3b2)">Only the account owner can change the plan lenders see. You can start your own draft from it.</div>';
      }
      if (ready) {
        var btns = [];
        if (p && p.status === 'draft' && S.mayActivate) btns.push('<button class="btn" type="button" data-act="activate">Make this the plan lenders see</button>');
        if (readOnly()) btns.push('<button class="btn" type="button" data-act="fork">Start my own draft</button>');
        if (p && !readOnly()) btns.push('<button class="btn" type="button" data-act="archive">' + (p.status === 'active' ? 'Archive (lenders stop seeing it)' : 'Archive draft') + '</button>');
        if (p && !readOnly()) btns.push('<button class="btn" type="button" data-act="delete">Delete plan</button>');
        if (btns.length) h += '<div class="row-sb" style="gap:8px;flex-wrap:wrap">' + btns.join('') + '</div>';
        if (p && p.status === 'draft' && !S.mayActivate) {
          h += '<div data-plan-ask style="font-size:11.5px;color:var(--dim);margin-top:6px">Ask the account owner to make this the plan lenders see.</div>';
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
      }
      if (S.note) h += '<div data-plan-note style="font-size:12px;margin-top:8px;color:var(--warn,#f5b84b)">' + esc(S.note) + '</div>';
      card.innerHTML = h;
      card.querySelectorAll('[data-act]').forEach(function (b) {
        b.addEventListener('click', function () { act(b.getAttribute('data-act')); });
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
      if (S.server === 'ready' && saved) {
        el.textContent = '✓ saved to your account';
        el.style.color = 'var(--ok,#4ade80)';
      } else if (S.server === 'ready') {
        el.textContent = readOnly() ? 'view only' : 'signed in: your edits save to your account';
        el.style.color = 'var(--mut,#9aa3b2)';
      } else {
        el.textContent = 'kept on this device';
        el.style.color = 'var(--mut,#9aa3b2)';
      }
    }

    function renderSections() {
      var m = S.st.mode, p = S.st.sections, ro = readOnly();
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
            S.st.sections[ta.getAttribute('data-sec')] = ta.value;
            changed();
          });
        });
      }
    }

    function render(saved) { renderCard(); renderSections(); updateBadge(saved); }

    // ── saving ──
    function changed() {
      dirty = true;
      localWrite();
      if (S.server !== 'ready') { updateBadge(false); return; }
      if (timer) win.clearTimeout(timer);
      timer = win.setTimeout(function () { timer = null; save(); }, SAVE_DEBOUNCE_MS);
    }

    function fail(r, verb) {
      var pr = saveProblem(r, verb);
      S.note = pr.words;
      if (pr.offline) { S.server = 'offline'; localWrite(); }
      return pr;
    }

    // one save in flight; edits made meanwhile are saved right after it
    function save() {
      if (S.server !== 'ready' || readOnly()) return Promise.resolve(false);
      if (saving) return saving;            // its answer re-saves if the text changed meanwhile
      dirty = false;
      var body = toPayload(S.st, S.plan);
      var req = S.plan ? api.update(S.plan.id, body) : api.create(Object.assign({ status: 'draft' }, body));
      saving = req.then(function (r) {
        saving = null;
        if (r && r.ok && isObj(r.data)) {
          S.plan = r.data; S.archived = false; S.note = '';
          renderCard(); updateBadge(true);
          return dirty ? save() : true;
        }
        fail(r, 'save'); dirty = true;
        renderCard(); updateBadge(false);
        return false;
      });
      return saving;
    }

    function flushSave() {
      if (timer) { win.clearTimeout(timer); timer = null; }
      if (dirty || saving) return save();
      return Promise.resolve(true);
    }

    function loadSource() {
      var id = S.plan && isObj(S.plan.details) ? S.plan.details.source_document_id : null;
      if (!S.plan || !id) { S.source = null; return Promise.resolve(); }
      return api.source(S.plan.id).then(function (r) {
        S.source = (r && r.ok) ? r.data : null;
        renderCard();
      });
    }

    // ── actions ──
    function patchPlan(patch, verb) {
      if (!S.plan) return Promise.resolve(false);
      return flushSave().then(function () {
        return api.update(S.plan.id, patch).then(function (r) {
          if (r && r.ok && isObj(r.data)) { S.plan = r.data; S.note = ''; return true; }
          fail(r, verb); return false;
        });
      });
    }

    function act(what) {
      if (S.busy) return Promise.resolve(false);
      S.busy = true;
      var done = function (v) { S.busy = false; render(v === true); return v; };
      if (what === 'activate') return patchPlan({ status: 'active' }, 'activate').then(done);
      if (what === 'archive') {
        return patchPlan({ status: 'archived' }, 'archive').then(function (okd) {
          if (okd) { S.plan = null; S.archived = true; S.source = null; S.st = emptyState(); localWrite(); }
          return done(okd);
        });
      }
      if (what === 'delete') {
        var yes = typeof win.confirm === 'function' ? win.confirm('Delete this plan for good? This cannot be undone.') : false;
        if (!yes || !S.plan) return Promise.resolve(done(false));
        if (timer) { win.clearTimeout(timer); timer = null; }
        dirty = false;
        return (saving || Promise.resolve()).then(function () {
          return api.del(S.plan.id);
        }).then(function (r) {
          if (r && r.ok) { S.plan = null; S.source = null; S.st = emptyState(); S.note = 'Plan deleted.'; localWrite(); return done(false); }
          fail(r, 'delete'); return done(false);
        });
      }
      if (what === 'fork') {
        // a member's own draft, starting from the active plan's words
        var body = Object.assign({ status: 'draft' }, toPayload(S.st, null));
        if (S.plan && S.plan.details && S.plan.details.source_document_id) body.details.source_document_id = S.plan.details.source_document_id;
        body.title = 'My draft';
        return api.create(body).then(function (r) {
          if (r && r.ok && isObj(r.data)) { S.plan = r.data; S.note = ''; return loadSource().then(function () { return done(true); }); }
          fail(r, 'save'); return done(false);
        });
      }
      if (what === 'unlink') {
        var details = Object.assign({}, (S.plan && S.plan.details) || {}, { source_document_id: null });
        return patchPlan({ details: details }, 'save').then(function (okd) {
          if (okd) S.source = null;
          return done(okd);
        });
      }
      return Promise.resolve(done(false));
    }

    function dropFile(file) {
      if (S.server !== 'ready' || readOnly()) return Promise.resolve(false);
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
        var ensure = S.plan ? flushSave() : save();
        return ensure.then(function () {
          if (!S.plan) { renderCard(); return false; }
          var details = Object.assign({}, S.plan.details || {}, { source_document_id: docId });
          return api.update(S.plan.id, { details: details }).then(function (r) {
            if (r && r.ok && isObj(r.data)) { S.plan = r.data; S.note = ''; return loadSource().then(function () { render(true); return true; }); }
            fail(r, 'save'); renderCard(); return false;
          });
        });
      });
    }

    // ── wiring the screen's own controls ──
    var segEl = $('bp-seg');
    if (segEl) {
      segEl.querySelectorAll('[data-mode]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (readOnly()) return;
          S.st.mode = b.getAttribute('data-mode') === 'auto' ? 'auto' : 'manual';
          renderSections(); changed();
        });
      });
    }
    var lender = $('bp-to-lender');
    if (lender) {
      lender.addEventListener('click', function () {
        var open = function () {
          try { if (win.parent && win.parent !== win) win.parent.postMessage({ type: 'tcc:open-layer', layer: 'lender-packet' }, '*'); } catch (e) {}
        };
        if (window.FLState && FLState.flush) FLState.flush();
        flushSave().then(open, open);
      });
    }
    if (win.addEventListener) {
      win.addEventListener('pagehide', function () { flushSave(); if (window.FLState && FLState.flush) FLState.flush(); });
    }

    // ── first paint, then the account's plan ──
    var cached = localRead();
    var cachedMoved = isObj(cached) && cached.moved_to_plan === true;
    if (asState(cached)) S.st = asState(cached);
    render(false);

    // No plan in the account yet: this person's earlier text becomes its first draft, ONCE — the
    // browser copy if it holds unsaved text, else the earlier screen's tile-state row. Afterwards
    // the tile-state row is marked moved_to_plan so it is never carried in again.
    function migrateOnce() {
      if (cachedMoved) { S.st = emptyState(); return Promise.resolve(false); }
      var from = anyText(S.st) ? Promise.resolve(null)
        : (window.FLState && FLState.load)
          ? FLState.load(STATE_KEY, PLAN_KEY).then(function (lr) { return lr && lr.value; }, function () { return null; })
          : Promise.resolve(null);
      return from.then(function (v) {
        if (isObj(v) && v.moved_to_plan === true) { S.st = emptyState(); return false; }
        if (asState(v)) S.st = asState(v);
        if (!anyText(S.st)) return false;
        dirty = true;
        return save().then(function (okd) {
          if (okd && S.plan && window.FLState && FLState.save) {
            FLState.save(STATE_KEY, PLAN_KEY, { mode: S.st.mode, sections: {}, moved_to_plan: true });
            localWrite();
          }
          return okd;
        });
      });
    }

    function roleRead() {
      if (!window.flMe || !flMe.read) return Promise.resolve(null);
      return flMe.read().then(function (r) { return (r && r.ok && isObj(r.data)) ? r.data : null; }, function () { return null; });
    }

    var ready = Promise.all([roleRead(), api.list()]).then(function (res) {
      var me = res[0], r = res[1];
      if (me) {
        S.me = me.user_id || null;
        S.mayActivate = me.role === 'genesis' || me.is_genesis === true ||
          (me.role === 'owner' && typeof me.tenant_id === 'string' && !!me.tenant_id);
      }
      if (!(r && r.ok && Array.isArray(r.data))) { fail(r, 'list'); render(false); return S; }
      S.server = 'ready';
      var plan = pickPlan(r.data, S.me);
      if (plan) {
        S.plan = plan;
        S.st = fromPlan(plan);
        localWrite();
        render(false);
        return loadSource().then(function () { return S; });
      }
      return migrateOnce().then(function (okd) {
        render(okd === true);
        return S;
      });
    });

    return {
      ready: ready,
      state: function () { return S; },
      save: save,
      flush: flushSave,
      act: act,
      dropFile: dropFile,
    };
  }

  window.FLPlanScreen = { mount: mount };
})();
