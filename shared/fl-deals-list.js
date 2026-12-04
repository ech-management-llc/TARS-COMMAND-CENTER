/* shared/fl-deals-list.js — the "Your deals" card (W2-06): the account's saved deals, filtered by stage, each one
   opened by its id or dropped. Load AFTER shared/fl-api.js and shared/fl-api-deals.js (and after shared/fl-state.js
   on a page that has it). The Deal Finder and the Deal Decider mount it; the Deal Analyzer can mount it the same way.

     var list = FLDealsList.mount({
       host: '#deals-host',            // a selector or an element
       onOpen: function (deal) {},     // optional: what Open does on this page (the Decider opens the deal in place).
                                       //   Left out: open by stage (util.openTarget). Found and Analyzing go to the
                                       //   Deal Analyzer with the deal carried; Deciding, Buying and Dropped go to the
                                       //   Deal Decider.
       onChange: function (deals) {},  // optional: after every load
       emptyText: '...'                // optional: the words when the account has no deals yet
     });
     list.reload()   list.deals()   list.setCurrent(id)

   One request per load (GET /api/deals, newest first); the stage chips filter in the browser. Drop asks first,
   then sends PATCH {stage:'dead'}. A deal is never deleted (the server has no delete, by design): it stays in the
   list under Dropped. Every value reaches the page through esc(); clicks are read from data attributes, never from
   inline handlers.

   Opening carries the deal across tiles in this person's browser only:
     fl_deal_pipeline_v1  the Finder -> Analyzer carry the Analyzer already reads ({deal_id, address, price, ...})
     fl_deal_open_v1      {deal_id, layer, at}: "open this deal" for the tile it names; takeOpen(layer) reads it once
                          and only for ten minutes
   On its own (no board around the tile), Open goes straight to the other tile's page with ?deal=<id>.

   FLDealsList.util holds the pure parts the node tests run: CHIPS, filter, counts, openTarget, pipelineFor. */
(function () {
  'use strict';
  if (window.FLDealsList) return;

  var OPEN_KEY = 'fl_deal_open_v1';
  var PIPE_KEY = 'fl_deal_pipeline_v1';
  var OPEN_MAX_AGE_MS = 10 * 60 * 1000;
  var CHIPS = [
    ['open', 'In progress'], ['finder', 'Found'], ['analyzer', 'Analyzing'], ['decider', 'Deciding'],
    ['won', 'Buying'], ['dead', 'Dropped'], ['all', 'All']
  ];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function deals() { return window.flDeals || null; }
  function util() { var d = deals(); return (d && d.util) || null; }
  function signedIn() { return !!(window.flApi && window.flApi.authed && window.flApi.authed()); }
  function stageWords(code) { var u = util(); return u ? u.stageLabel(code) : String(code || ''); }
  function verdictWords(code) { var u = util(); return u ? u.verdictLabel(code) : String(code || ''); }

  /* ── pure parts ──────────────────────────────────────────────── */

  function inChip(deal, chip) {
    var st = deal && deal.stage;
    if (chip === 'all') return true;
    if (chip === 'open') return st === 'finder' || st === 'analyzer' || st === 'decider';
    return st === chip;
  }
  function filter(list, chip) {
    return (Array.isArray(list) ? list : []).filter(function (d) { return d && inChip(d, chip); });
  }
  function counts(list) {
    var c = {};
    CHIPS.forEach(function (ch) { c[ch[0]] = filter(list, ch[0]).length; });
    return c;
  }
  // Which tile opens a deal: the Analyzer while it is still being found or analyzed, the Decider after that.
  function openTarget(deal) {
    var st = deal && deal.stage;
    return (!st || st === 'finder' || st === 'analyzer') ? 'deal-analyzer' : 'deal-screener';
  }
  function num(v) {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  // The Finder -> Analyzer carry for a saved deal (the same keys the Finder writes for a new one).
  function pipelineFor(deal, now) {
    var a = (deal && deal.analysis && typeof deal.analysis === 'object') ? deal.analysis : {};
    var bb = (deal && deal.buy_box && typeof deal.buy_box === 'object') ? deal.buy_box : {};
    var box = {};
    Object.keys(bb).forEach(function (k) { if (k !== 'price') box[k] = bb[k]; });
    var price = num(a.price);
    if (price === null) price = num(bb.price);
    return {
      deal_id: deal && deal.id != null ? String(deal.id) : null,
      address: (deal && deal.address) || '', price: price, source: (deal && deal.source) || '',
      rent: num(a.rentMonthly), units: num(a.units), beds: num(a.beds), baths: num(a.baths), sqft: num(a.sqft),
      entity_code: (deal && deal.entity_code) || null, buybox: box,
      at: (now ? new Date(now) : new Date()).toISOString(), opened: true
    };
  }

  /* ── this person's browser copy ──────────────────────────────── */

  function getLocal(key) {
    try {
      if (window.FLState && FLState.local) return FLState.local(key);
      return JSON.parse(localStorage.getItem(key) || 'null');
    } catch (e) { return null; }
  }
  function setLocal(key, value) {
    try {
      if (window.FLState && FLState.setLocal) FLState.setLocal(key, value);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {}
  }
  function removeLocal(key) {
    try {
      if (window.FLState && FLState.removeLocal) FLState.removeLocal(key);
      else localStorage.removeItem(key);
    } catch (e) {}
  }
  function savePipe(pipe) {
    if (window.FLState && FLState.save) { FLState.save('deal_pipeline', PIPE_KEY, pipe); if (FLState.flush) FLState.flush(); }
    else { try { localStorage.setItem(PIPE_KEY, JSON.stringify(pipe)); } catch (e) {} }
  }

  // "Open this deal" left for `layer` by another tile: read once (it is removed), and only while it is fresh.
  function takeOpen(layer, now) {
    var r = getLocal(OPEN_KEY);
    if (!r || typeof r !== 'object' || r.layer !== layer) return null;   // another tile's request stays for it
    removeLocal(OPEN_KEY);
    var t = Date.parse(r.at), n = (now == null) ? Date.now() : now;
    if (!isFinite(t) || n - t > OPEN_MAX_AGE_MS || t - n > 60000) return null;
    return (typeof r.deal_id === 'string' && r.deal_id) ? r.deal_id : null;
  }

  // The default Open: carry the deal, then ask the board for the tile (or go to its page when there is no board).
  function openByStage(deal) {
    if (!deal || deal.id == null) return null;
    var target = openTarget(deal);
    if (target === 'deal-analyzer') savePipe(pipelineFor(deal));
    setLocal(OPEN_KEY, { deal_id: String(deal.id), layer: target, at: new Date().toISOString() });
    var framed = false;
    try { framed = !!(window.parent && window.parent !== window); } catch (e) { framed = true; }
    if (framed) {
      try {
        if (target === 'deal-analyzer') window.parent.postMessage({ type: 'tcc:open-layer', layer: 'deal-analyzer' }, '*');
        else window.parent.postMessage({ type: 'tcc:open-layer', layer: 'deal-screener' }, '*');
      } catch (e) {}
    } else {
      try { window.location.href = '../../' + target + '/artifact/index.html?deal=' + encodeURIComponent(String(deal.id)); } catch (e) {}
    }
    return target;
  }

  /* ── the card ────────────────────────────────────────────────── */

  var cssDone = false;
  function injectCss() {
    if (cssDone || !document.head) return;
    cssDone = true;
    var css =
      '.fldl-chips{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px}' +
      '.fldl-chip{cursor:pointer;font:inherit;font-size:11px;font-weight:700;border-radius:999px;padding:4px 10px;' +
        'border:1px solid var(--line,#cbd5e0);background:transparent;color:inherit}' +
      '.fldl-chip.on{background:var(--accent,#4a6fa5);border-color:var(--accent,#4a6fa5);color:#fff}' +
      '.fldl-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;' +
        'border-top:1px solid var(--line,#e2e8f0)}' +
      '.fldl-main{min-width:0;flex:1}' +
      '.fldl-addr{display:block;font-weight:700;font-size:13px;overflow-wrap:anywhere}' +
      '.fldl-meta{display:flex;flex-wrap:wrap;gap:6px;font-size:11px;opacity:.85;margin-top:3px;align-items:center}' +
      '.fldl-stage{font-weight:700;border:1px solid currentColor;border-radius:999px;padding:1px 7px}' +
      '.fldl-acts{display:flex;gap:6px;flex-shrink:0}' +
      '.fldl-btn{cursor:pointer;font:inherit;font-size:12px;font-weight:700;border-radius:6px;padding:5px 10px;' +
        'border:1px solid var(--line,#cbd5e0);background:transparent;color:inherit}' +
      '.fldl-btn.primary{background:var(--accent,#4a6fa5);border-color:var(--accent,#4a6fa5);color:#fff}' +
      '.fldl-btn[disabled]{opacity:.5;cursor:default}' +
      '.fldl-note,.fldl-msg{font-size:12px;opacity:.9;line-height:1.5}' +
      '.fldl-msg{margin-top:6px}' +
      '.fldl-err{font-size:12px;color:#dc2626;line-height:1.5;margin-bottom:6px}' +
      '@media (max-width:520px){.fldl-row{flex-direction:column;align-items:flex-start}}';
    var st = document.createElement('style');
    st.id = 'fldl-css';
    st.textContent = css;
    document.head.appendChild(st);
  }

  function dayText(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    try { return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); }
    catch (e) { return String(iso).slice(0, 10); }
  }

  function mount(opts) {
    opts = opts || {};
    var host = typeof opts.host === 'string' ? document.querySelector(opts.host) : opts.host;
    if (!host) return null;
    injectCss();
    var state = { list: [], chip: 'open', picked: false, status: 'loading', error: '', note: '', current: null, busy: {} };
    var seq = 0;
    var emptyText = opts.emptyText || 'No deals yet. Enter a property in the Deal Finder to start one.';

    function find(id) {
      for (var i = 0; i < state.list.length; i++) { if (String(state.list[i].id) === String(id)) return state.list[i]; }
      return null;
    }

    function rowHtml(d) {
      var id = String(d.id);
      var meta = '<span class="fldl-stage">' + esc(stageWords(d.stage)) + '</span>';
      if (d.entity_code) meta += '<span>' + esc(d.entity_code) + '</span>';
      var vw = verdictWords(d.verdict);
      if (vw) meta += '<span>' + esc(vw) + '</span>';
      if (d.decision && d.decision.promoted_property_id) meta += '<span>In your properties</span>';
      var day = dayText(d.updated_at || d.created_at);
      if (day) meta += '<span>Updated ' + esc(day) + '</span>';
      if (state.current && state.current === id) meta += '<span>Open on this page</span>';
      var busy = !!state.busy[id];
      var acts = '<button type="button" class="fldl-btn primary" data-dl-open="' + esc(id) + '"' +
        (busy ? ' disabled' : '') + '>Open</button>';
      if (d.stage !== 'dead') {
        acts += '<button type="button" class="fldl-btn" data-dl-drop="' + esc(id) + '"' +
          (busy ? ' disabled' : '') + '>Drop</button>';
      }
      return '<div class="fldl-row" data-dl-row="' + esc(id) + '"><div class="fldl-main">' +
        '<span class="fldl-addr">' + esc(d.address || 'No address yet') + '</span>' +
        '<span class="fldl-meta">' + meta + '</span></div><div class="fldl-acts">' + acts + '</div></div>';
    }

    function render() {
      var html = '';
      if (state.status === 'signed-out') {
        html = '<div class="fldl-note">' + esc(state.error || 'Sign in to see your saved deals.') + '</div>';
      } else if (state.status === 'loading') {
        html = '<div class="fldl-note">Loading your deals…</div>';
      } else if (state.status === 'error') {
        html = '<div class="fldl-err">' + esc(state.error) + '</div>' +
          '<button type="button" class="fldl-btn" data-dl-reload="1">Try again</button>';
      } else if (!state.list.length) {
        html = '<div class="fldl-note">' + esc(emptyText) + '</div>';
      } else {
        var c = counts(state.list);
        html = '<div class="fldl-chips" role="group" aria-label="Show deals by stage">' + CHIPS.map(function (ch) {
          var on = ch[0] === state.chip;
          return '<button type="button" class="fldl-chip' + (on ? ' on' : '') + '" data-dl-chip="' + esc(ch[0]) +
            '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(ch[1]) + ' ' + esc(c[ch[0]]) + '</button>';
        }).join('') + '</div>';
        var rows = filter(state.list, state.chip);
        html += rows.length ? rows.map(rowHtml).join('') : '<div class="fldl-note">No deals in this group.</div>';
      }
      if (state.note) html += '<div class="fldl-msg" role="status">' + esc(state.note) + '</div>';
      host.innerHTML = html;
    }

    function load() {
      if (!signedIn()) { state.status = 'signed-out'; state.error = ''; render(); return Promise.resolve(); }
      var D = deals();
      if (!D || typeof D.listX !== 'function') {
        state.status = 'error';
        state.error = 'Your deals could not be loaded: this page is missing a part. Reload the page.';
        render();
        return Promise.resolve();
      }
      if (state.status !== 'ok') { state.status = 'loading'; render(); }
      var my = ++seq;
      return D.listX().then(function (r) {
        if (my !== seq) return;
        if (r && r.ok && Array.isArray(r.data)) {
          state.list = r.data.filter(function (d) { return d && d.id != null; });
          state.status = 'ok';
          // nothing in progress and the person has not picked a group: show them all rather than an empty group
          if (!state.picked) state.chip = filter(state.list, 'open').length ? 'open' : 'all';
        } else if (r && r.status === 401) {
          state.status = 'signed-out';
          state.error = 'Your session ended. Sign in again to see your deals.';
        } else if (r && r.status === 0 && !signedIn()) {
          state.status = 'signed-out';
          state.error = '';
        } else {
          state.status = 'error';
          state.error = D.message ? D.message(r, 'list') : 'Your deals could not be loaded.';
        }
        render();
        if (typeof opts.onChange === 'function') { try { opts.onChange(state.list.slice()); } catch (e) {} }
      });
    }

    function drop(id) {
      var d = find(id), D = deals();
      if (!d || !D || typeof D.updateX !== 'function') return;
      var name = d.address ? '"' + d.address + '"' : 'this deal';
      if (!window.confirm('Drop ' + name + '? It moves to Dropped and stays in your list there. Nothing is deleted.')) return;
      state.busy[String(id)] = true;
      state.note = '';
      render();
      D.updateX(id, { stage: 'dead' }).then(function (r) {
        delete state.busy[String(id)];
        if (r && r.ok) {
          state.note = 'Dropped. It is under Dropped if you want it back.';
          return load();
        }
        state.note = D.message ? D.message(r, 'drop') : 'The deal was not changed.';
        render();
      });
    }

    host.addEventListener('click', function (e) {
      var t = e.target && e.target.closest
        ? e.target.closest('[data-dl-chip],[data-dl-open],[data-dl-drop],[data-dl-reload]') : null;
      if (!t || !host.contains(t) || t.disabled) return;
      var chip = t.getAttribute('data-dl-chip');
      if (chip) { state.chip = chip; state.picked = true; state.note = ''; render(); return; }
      if (t.getAttribute('data-dl-reload')) { load(); return; }
      var openId = t.getAttribute('data-dl-open');
      if (openId) {
        var d = find(openId);
        if (!d) return;
        state.note = '';
        if (typeof opts.onOpen === 'function') opts.onOpen(d);
        else openByStage(d);
        return;
      }
      var dropId = t.getAttribute('data-dl-drop');
      if (dropId) drop(dropId);
    });

    load();
    return {
      reload: load,
      deals: function () { return state.list.slice(); },
      setCurrent: function (id) { state.current = id ? String(id) : null; render(); }
    };
  }

  window.FLDealsList = {
    mount: mount,
    openByStage: openByStage,
    takeOpen: takeOpen,
    OPEN_KEY: OPEN_KEY,
    util: { CHIPS: CHIPS, filter: filter, counts: counts, openTarget: openTarget, pipelineFor: pipelineFor }
  };
})();
