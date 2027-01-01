/* ════════════════════════════════════════════════════════════════
   TCC — Platform v1 · AI EMPLOYEES
   - Global "TARS" employee (sees all layers) + per-layer employees.
   - Signed in, both talk to the hosted read-only advisor (flAgent, fl-agent
     service); each conversation is saved on the person's account by that
     service and reloaded from /api/ai (flAiMemory). Signed out or with the
     advisor unreachable, an HONEST fallback answers: it says what it can
     read live and never fabricates figures.
   - In-tile view edits ("add a late-fee column") are saved per person through
     FLState (tile-state key viewcfg::<layer>).
   ════════════════════════════════════════════════════════════════ */
(function(){
'use strict';

let TENANT = null;
let STATE  = null;
// Lane 4b: the live conversation thread id per scope ('all' = global TARS | a layer id).
// The agent service persists each turn to FL Postgres and returns the thread id; we keep it
// to continue the thread and to reload history on a fresh page load.
const convByScope = {};
// TD-121: the history load per scope, as a promise. A message sent before it finishes waits for it, so the send
// continues the saved thread instead of opening a second one (the agent service starts a new thread for a send that
// carries no conversation id).
const hydrating = {};
// (The old "memory store" object here was a stub: load() always said not connected and append() queued entries
// in the page that nothing ever read. It is removed. Conversation memory is real and lives on the account —
// the agent service saves each turn; hydrateHistory reloads it.)

/* ════════════════════════════════════════════════════════════════
   AGENT BACKEND — honest stub. Returns HTML strings.
   Surfaces real, live facts it can actually read from STATE; otherwise
   says it doesn't have that wired yet. Never fabricates numbers.
   ════════════════════════════════════════════════════════════════ */
const pendingNote = 'Live answers come from the Foundation Layer advisor, which needs you signed in and the advisor service reachable — right now I can’t reach it. I won’t make numbers up in the meantime.';

function liveFinanceFacts(){
  const fl = STATE && STATE.data && STATE.data.fl;
  if (!fl) return null;
  const cr = fl.capital_rules || {};
  const liq = cr.liquidity;
  const bits = [];
  if (liq && liq.value!=null) bits.push('Liquidity reads <b>'+window.TCC.fmtMoney(liq.value)+'</b> ('+(liq.status||'—')+(liq.headroom!=null?', '+window.TCC.fmtMoney(liq.headroom)+' over the floor':'')+')');
  const pend = ['ltv','dscr','per_door'].filter(k=>cr[k]&&cr[k].status==='UNKNOWN');
  if (pend.length) bits.push(pend.map(k=>k.toUpperCase().replace('PER_DOOR','PER-DOOR')).join(', ')+' read pending (ledger still on sandbox)');
  return bits.length ? bits.join('. ')+'.' : null;
}

function liveMarketFacts(){
  const s = STATE, k = s && s.county;
  const rev = s && s.data && s.data.reventure, cen = s && s.data && s.data.census;
  if (!k || !rev || !rev.counties[k]) return null;
  const c = rev.counties[k];
  const label = c.label || k;
  let out = label + ': cap rate <b>'+(c.cap_rate?c.cap_rate.value+'%':'—')+'</b>, total vacancy '+(c.vacancy_rate?c.vacancy_rate.value+'%':'—')+' (incl. seasonal)';
  if (cen && cen.counties[k]) out += ', rental vacancy '+cen.counties[k].rental_vacancy_rate_pct+'% (Census ACS)';
  return out + '.';
}

// reply for a per-layer employee
function layerReply(layer, emp, text){
  const t = (text||'').toLowerCase();
  let live = null;
  if (layer.id === 'financials' || layer.id === 'capital-rules') live = liveFinanceFacts();
  else if (layer.group === 'market' || layer.id==='portfolio') live = liveMarketFacts();
  let head = 'I’m '+esc(emp.name)+', the '+esc(emp.role)+' for <b>'+esc(layer.title)+'</b>.';
  if (live) return head+' Here’s what I can read live right now — '+live+' <span style="color:var(--dim)">('+pendingNote+')</span>';
  return head+' '+pendingNote;
}

// honest stub reply for the global TARS employee (used when not signed in / agent offline)
function globalStubReply(text){
  const fin = liveFinanceFacts(), mkt = liveMarketFacts();
  const parts = [];
  if (fin) parts.push('💰 '+fin);
  if (mkt) parts.push('📊 '+mkt);
  const g = (TENANT && TENANT.global_agent) || {};
  let head = 'I’m '+esc(g.name||'TARS')+'. I can see every layer.';
  if (parts.length) return head+'<br><br>Live right now:<br>'+parts.join('<br>')+'<br><br><span style="color:var(--dim)">'+pendingNote+'</span>';
  return head+' '+pendingNote;
}

// LIVE global TARS reply (Lane 4a) — hosted read-only advisor when signed in; honest stub otherwise.
// Never fabricates: if the agent isn't reachable or returns nothing, we fall back to the stub.
async function globalReply(text){
  if (window.flAgent && window.flAgent.authed && window.flAgent.authed()){
    let res = null;
    try { res = await flChat('all', text, liveContextHint()); } catch(e){ res = null; }
    if (res && res.answer){ draftsMade(res); return renderAgentAnswer(res); }
    // session died mid-use (token expired + refresh failed) -> prompt re-sign-in, not the stub
    if (window.flApi && flApi.authExpired && flApi.authExpired()){
      return 'Your session expired (sign-ins last about an hour). Sign in to the Command Center again to use the live advisor. <span style="color:var(--dim)">I won’t answer from stale data in the meantime.</span>';
    }
    // not signed in to FL / API error / empty -> honest stub (no fabrication)
  }
  return globalStubReply(text);
}
function formatAnswer(s){ return escd(s).replace(/\*\*([^*\n]+)\*\*/g,'<b>$1</b>').replace(/\n/g,'<br>'); }
function liveContextHint(){ try { if (STATE && STATE.openLayer) return 'viewing the '+STATE.openLayer+' tile'; } catch(e){} return ''; }

// Lane 4b: call the live advisor threading the per-scope conversation id; remember the id it
// returns so the next turn continues the same thread (and it survives a reload via hydrateHistory).
async function flChat(scope, text, hint){
  const opts = { scope: scope, conversation_id: convByScope[scope] || null };
  const res = await window.flAgent.chat(text, { scope: scope, hint: hint }, opts);
  if (res && res.conversation_id) convByScope[scope] = res.conversation_id;
  return res;
}

// W6-INT RB-2: the chat containers are polite logs (role="log"), so a screen reader reads whatever is added to them.
// The saved thread (up to 50 turns) goes in while the log is switched off (aria-live="off" wins over the role's own
// "polite"), and the log is switched back on shortly after, so only new turns are read aloud, not the whole history.
const QUIET_RESTORE_MS = 400;
function quietInsert(el, html){
  if (!(el.setAttribute && el.getAttribute && el.hasAttribute && el.removeAttribute)) { el.insertAdjacentHTML('beforeend', html); return; }
  const had = el.hasAttribute('aria-live');
  const prev = had ? el.getAttribute('aria-live') : null;
  el.quietDepth = (el.quietDepth || 0) + 1;
  if (el.quietDepth === 1) el.quietPrev = { had: had, prev: prev };
  el.setAttribute('aria-live', 'off');
  el.insertAdjacentHTML('beforeend', html);
  setTimeout(function(){
    el.quietDepth -= 1;
    if (el.quietDepth > 0) return;
    const p = el.quietPrev || { had: false };
    if (p.had) el.setAttribute('aria-live', p.prev); else el.removeAttribute('aria-live');
  }, QUIET_RESTORE_MS);
}

// Load + render a scope's persisted history into a messages container (best-effort, honest).
// Signed-out or hub-unreachable -> leaves the fresh greeting in place (ephemeral session); never
// crashes, never fabricates a turn. Returns true if it rendered prior turns.
async function hydrateHistory(scope, msgsEl){
  if (!msgsEl) return false;
  if (!(window.flAiMemory && window.flApi && flApi.authed && flApi.authed())) return false;
  try {
    const convs = await window.flAiMemory.conversations(scope);
    if (!convs || !convs.length) return false;        // no prior thread -> fresh session
    const conv = convs[0];                            // newest (server orders by updated_at desc)
    const msgs = await window.flAiMemory.messages(conv.id, 50);
    if (!msgs || !msgs.length) return false;
    convByScope[scope] = conv.id;                     // continue this thread on the next send
    let html = '<div class="memline"><span class="pulse"></span> '+esc('Loaded your saved conversation from memory.')+'</div>';
    msgs.forEach(function(m){
      if (m.role === 'user') html += '<div class="emsg u">'+escd(m.content||'')+'</div>';
      else if (m.role === 'assistant') html += '<div class="emsg a">'+formatAnswer(m.content||'')+'</div>';
    });
    quietInsert(msgsEl, html);
    msgsEl.scrollTop = msgsEl.scrollHeight;
    return true;
  } catch(e){ return false; }                          // ephemeral fallback — keep the greeting
}

// TD-121: start a scope's history load once, and remember it; a send awaits historyReady(scope) first. The wait is
// capped, so a load that never answers cannot hold a message back for good (past the cap the send goes ahead; the load,
// if it lands later, still renders and the next send continues its thread).
const HISTORY_WAIT_MS = 8000;
function cappedHistory(p){
  if (!p) return Promise.resolve(false);
  return Promise.race([p, new Promise(function(res){ setTimeout(function(){ res(false); }, HISTORY_WAIT_MS); })]);
}
// the global chat is built once per page, so its load is kept by scope ('all'); a tile's chat dock is built afresh each
// time the tile opens, so it keeps its own load (injectLayerEmployee)
function startHistory(scope, msgsEl){
  if (!hydrating[scope]) hydrating[scope] = hydrateHistory(scope, msgsEl).catch(function(){ return false; });
  return hydrating[scope];
}
function historyReady(scope){ return cappedHistory(hydrating[scope]); }

// a chat turn that drafted something for approval tells the board, so the 'N to review' badge re-reads (app.js listens)
function draftsMade(res){
  if (!(res && Array.isArray(res.proposals) && res.proposals.length)) return;
  try { window.dispatchEvent(new Event('tcc:approvals-changed')); } catch(e){}
}

// shared renderer for a live agent answer (tools_called + truncation note)
function renderAgentAnswer(res){
  let out = formatAnswer(res.answer);
  const names = (res.tools_called||[]).map(function(t){return t.tool;})
    .filter(function(v,i,a){return a.indexOf(v)===i;});
  if (names.length) out += '<div class="memline" style="margin-top:8px"><span class="pulse"></span> read live: '+esc(names.join(', '))+'</div>';
  // a usage-cap refusal is not a per-request budget stop: the server's own answer says when to try again
  if (res.truncated && res.truncation_reason !== 'usage_cap') out += '<div style="color:var(--dim);margin-top:6px;font-size:.85em">(Stopped at this request\'s budget — ask something narrower and I\'ll finish.)</div>';
  return out;
}

// hint that focuses a per-layer employee on its area (scope itself is RLS-enforced server-side)
function layerHint(layer, emp){
  return 'The user is working in the '+ (layer.title||layer.id) +' area (layer id: '+layer.id+'). '+
    'Focus your answer on '+ (layer.title||layer.id) +'. You are '+ ((emp&&emp.name)||'the area assistant') +
    ', the '+ ((emp&&emp.role)||'advisor') +' for this area.';
}

// LIVE per-layer employee reply (Lane 4a) — same hosted advisor, scoped to this area; honest
// fallback to the layer stub when signed out / agent unreachable. Never fabricates.
async function layerAgentReply(layer, emp, text){
  if (window.flAgent && window.flAgent.authed && window.flAgent.authed()){
    let res = null;
    try { res = await flChat(layer.id, text, layerHint(layer, emp)); } catch(e){ res = null; }
    if (res && res.answer){ draftsMade(res); return renderAgentAnswer(res); }
    if (window.flApi && flApi.authExpired && flApi.authExpired())
      return 'Your session expired (sign-ins last about an hour). Sign in to the Command Center again to use the live advisor. <span style="color:var(--dim)">I won’t answer from stale data in the meantime.</span>';
    // not signed in / API error / empty -> honest stub (no fabrication)
  }
  return layerReply(layer, emp, text);
}

/* ════════════════════════════════════════════════════════════════
   IN-TILE VIEW CONFIG — the per-layer employee reshapes the tile in
   plain language ("add a late-fee column", "drop the trend chart").
   - Edits the layer's VIEW config only (columns/sections/widgets);
     never the underlying data.
   - Saved per PERSON through FLState (shared/fl-state.js): tile-state key 'viewcfg::<layer>' on the signed-in
     account, with this person's browser copy for the first paint; signed out it is on this browser only.
     (The pre-TD-264 plain browser copy, tcc_viewcfg_<layer>, cannot be told apart between people and is
     dropped unread by FLState, as every other plain copy is.)
   - Supports undo. Scoped to the layer. Gated by role (canEdit).
   ════════════════════════════════════════════════════════════════ */
const VIEW_CACHE = Object.create(null);   // layer id -> this visit's copy, once read
function cleanOps(v){ return (v && Array.isArray(v.ops)) ? { ops: v.ops.filter(function(o){ return o && typeof o === 'object'; }) } : { ops:[] }; }
const ViewConfig = {
  key(layerId){ return 'viewcfg::' + String(layerId||'').toLowerCase().replace(/[^a-z0-9_.\-]+/g,'-').slice(0,70); },
  lsKey(layerId){ return 'tcc_viewcfg_' + layerId; },
  get(layerId){
    if (VIEW_CACHE[layerId]) return cleanOps(JSON.parse(JSON.stringify(VIEW_CACHE[layerId])));
    let local = null;
    try { local = (window.FLState && FLState.local) ? FLState.local(this.lsKey(layerId)) : null; } catch(e){ local = null; }
    return cleanOps(local);
  },
  // The account's copy, read once per visit per layer; resolves to it (or the browser copy when it cannot be read).
  load(layerId){
    if (!(window.FLState && FLState.load)) return Promise.resolve(this.get(layerId));
    const self = this;
    return FLState.load(this.key(layerId), this.lsKey(layerId)).then(function(r){
      if (r && (r.source === 'server' || r.source === 'local')) VIEW_CACHE[layerId] = cleanOps(r.value);
      else if (r && r.source === 'none' && window.flApi && flApi.authed && flApi.authed()) VIEW_CACHE[layerId] = { ops:[] };
      return self.get(layerId);
    }, function(){ return self.get(layerId); });
  },
  // Resolves to what the save did (FLState.saveNow: { ok, status, local? }), so the sentence the person reads can say it
  // truthfully (S-2); null when only the older fire-and-forget FLState.save is on the page.
  save(layerId, cfg){
    VIEW_CACHE[layerId] = cleanOps(cfg);
    if (window.FLState && FLState.saveNow){
      return FLState.saveNow(this.key(layerId), this.lsKey(layerId), VIEW_CACHE[layerId])
        .then(function(r){ return r || null; }, function(){ return { ok:false, status:0, local:true }; });
    }
    if (window.FLState && FLState.save) FLState.save(this.key(layerId), this.lsKey(layerId), VIEW_CACHE[layerId]);
    return Promise.resolve(null);
  },
  apply(layerId, op){ const c = this.get(layerId); c.ops.push(op); return { cfg:c, saved:this.save(layerId, c) }; },
  undo(layerId){ const c = this.get(layerId); const removed = c.ops.pop(); return { cfg:c, removed:removed, saved:this.save(layerId, c) }; },
  // Who may reshape a tile's view: the role the board holds (app.js — the SERVER's role for a real account, read from
  // /api/me; the picked role for a local demo). Only the demo's Read-only and Field roles may not: a view edit changes
  // that person's own view of the tile, never the data, so an owner, a member, or a role the server has not answered
  // yet ('unknown', which keeps today's board) may.
  canEdit(){ const role = (TENANT && TENANT.current_role) || 'unknown'; return role !== 'viewer' && role !== 'field' && role !== 'tenant'; },
  // the truthful sentence about where a view edit is kept, from what its save answered (r; null = no answer to read)
  whereSaved(r){
    if (r && r.ok) return 'It’s saved to your account, so it sticks on any device you sign in on';
    if (!(window.flApi && flApi.authed && flApi.authed())) return 'It’s saved on this browser only — sign in to keep it on your account';
    if (!r) return 'It’s being saved to your account';
    return 'It isn’t saved to your account (' + (r.status ? 'the server answered ' + r.status : 'the server couldn’t be reached') +
      '), so it lasts only until this page is reloaded — say it again in a moment to keep it';
  }
};

// natural-language → a view op (or null)
function parseViewCommand(text){
  const t = (text||'').trim().toLowerCase();
  if (/^(undo|revert)\b/.test(t)) return { type:'undo' };
  const m = t.match(/\b(add|show|include|remove|drop|hide|delete|take out)\b\s+(?:a |an |the |my )?(.+?)(?:\s+(column|columns|section|sections|field|fields|widget|chart|graph|tab|panel))?[.?!]*$/);
  if (!m) return null;
  const verb = m[1];
  const noun = m[3] || 'column';
  const target_type = /(section|tab|panel)/.test(noun) ? 'section' : /(widget|chart|graph)/.test(noun) ? 'widget' : 'col';
  const label = m[2].trim().replace(/\b(column|section|field|widget|chart|graph|tab|panel)s?\b/g,'').trim() || m[2].trim();
  const target = label.replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
  const type = /^(add|show|include)$/.test(verb) ? 'add' : 'remove';
  return { type, target_type, target, label };
}

// push the saved view config into the open drill-in iframe: this visit's copy at once, then — the first time a layer is
// opened in a visit — the account's copy once it is read, if it differs
const viewLoaded = Object.create(null);
function postViewConfig(layerId, cfg){
  const fr = document.getElementById('drill-iframe');
  if (!fr || !fr.contentWindow) return;
  // drill-ins are same-origin pages under layers/ — target our own origin, never '*' (CodeQL #3)
  try { fr.contentWindow.postMessage({ type:'tcc:viewcfg', layer:layerId, ops: cfg.ops }, window.location.origin); } catch(e){}
}
function pushViewConfig(layerId){
  const first = ViewConfig.get(layerId);
  postViewConfig(layerId, first);
  if (viewLoaded[layerId]) return;
  viewLoaded[layerId] = true;
  ViewConfig.load(layerId).then(function(cfg){
    if (JSON.stringify(cfg) !== JSON.stringify(first) && STATE && STATE.openLayer === layerId) postViewConfig(layerId, cfg);
  });
}

// route a layer-chat message: view-edit command first, else a normal reply
async function handleLayerMessage(layer, emp, text){
  const cmd = parseViewCommand(text);
  if (!cmd) return layerReply(layer, emp, text);
  if (!ViewConfig.canEdit())
    return 'You have view-only access on this tile, so I can’t change its layout — an Owner or Admin can.';
  const off = (window.flOffline && flOffline.refusal) ? flOffline.refusal() : '';
  if (off) return esc(off);
  if (cmd.type === 'undo'){
    const u = ViewConfig.undo(layer.id), removed = u.removed;
    pushViewConfig(layer.id);
    if (!removed) return 'Nothing to undo on the ' + esc(layer.title) + ' view.';
    const back = removed.type === 'add' ? 'removed' : 'restored';
    const ur = await u.saved;
    const note = (ur && !ur.ok && window.flApi && flApi.authed && flApi.authed()) ? ' ' + esc(ViewConfig.whereSaved(ur)) + '.' : '';
    return 'Reverted — ' + back + ' the <b>' + esc(removed.label) + '</b> ' + removed.target_type + '.' + note;
  }
  const applied = ViewConfig.apply(layer.id, cmd);
  pushViewConfig(layer.id);                     // the tile changes at once; the reply waits for the save's answer
  const saved = await applied.saved;
  const did = cmd.type === 'add' ? 'Added' : 'Removed';
  return did + ' the <b>' + esc(cmd.label) + '</b> ' + cmd.target_type + ' on your ' + esc(layer.title) +
    ' view. ' + esc(ViewConfig.whereSaved(saved)) +
    '. It changes only the view — never the underlying data — and you can say “undo” to revert.' +
    ' <span style="color:var(--dim)">(If a field has no data yet it shows blank until it does.)</span>';
}

/* ════════════════════════════════════════════════════════════════
   CHAT UI
   ════════════════════════════════════════════════════════════════ */
// a real escaper (the shell's TCC.esc in app.js plus the single quote) — never a pass-through: the old `(window.TCC?window.TCC.esc:String)(s)`
// rendered typed names raw whenever app.js had not run, and CodeQL (js/xss-through-dom, PR #23 alerts 13-15) could not see a sanitizer in it
// esc: all five HTML specials (& < > " ') — safe in text and inside a double- or single-quoted
// attribute. Every attribute value built from data goes through this one (TD-239: never a pass-through).
function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
// escd: display text that may carry its own entities (& left alone); quotes are escaped too so a
// stray attribute use cannot break out. Attribute values use esc().
function escd(s){ return String(s==null?'':s).replace(/[<>"']/g, function(c){ return {'<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }

function memLine(){
  // Lane 4b: when signed in, memory is LIVE — conversations + facts persist in FL Postgres,
  // RLS-scoped to the user, and reload across sessions/devices. Signed out -> honest pending.
  const authed = !!(window.flApi && flApi.authed && flApi.authed());
  const cls = authed ? 'memline' : 'memline pending';
  const txt = authed
    ? 'Memory: live — this conversation saves to your Foundation Layer account and reloads across sessions and devices.'
    : 'Memory: not saved — sign in to save this conversation to your account.';
  return '<div class="'+cls+'"><span class="pulse"></span> '+esc(txt)+'</div>';
}

/* ── per-layer employee (injected into the drill-in overlay chrome) ── */
function injectLayerEmployee(panel, layer){
  const emp = layer.employee;
  if (!emp) return;
  const bar = panel.querySelector('.pbar');
  if (!bar) return;
  // "Ask <name>" chip in the top bar
  // W6-09: the chip says whether its chat is open (aria-expanded) and which chat it opens (aria-controls)
  const dockId = 'empdock-'+String(layer.id||'layer').replace(/[^A-Za-z0-9_-]/g, '');
  const chip = document.createElement('button');
  chip.type = 'button'; chip.className = 'empchip';
  chip.setAttribute('aria-expanded', 'false'); chip.setAttribute('aria-controls', dockId);
  chip.innerHTML = '<span class="empav" aria-hidden="true">'+esc(emp.avatar||emp.name[0])+'</span> Ask '+esc(emp.name);
  bar.appendChild(chip);

  // chat dock (hidden until the chip is tapped), inserted right after the bar
  const dock = document.createElement('section');
  dock.setAttribute('aria-label', 'Chat with '+emp.name);
  dock.className = 'empchat'; dock.style.display = 'none'; dock.id = dockId;
  dock.innerHTML =
    '<div class="eh"><span class="empav" aria-hidden="true">'+esc(emp.avatar||emp.name[0])+'</span><div><div class="nm">'+esc(emp.name)+'</div><div class="ro">'+esc(emp.role)+'</div></div><button type="button" class="chat-x" aria-label="Close the chat with '+esc(emp.name)+'">✕</button></div>'+
    memLine(false)+
    '<div class="emsgs" role="log" aria-live="polite"><div class="emsg a">Hi, I’m '+esc(emp.name)+'. I’m on call for the '+esc(layer.title)+' layer.</div></div>'+
    '<div class="echips"></div>'+
    '<div class="einput"><input placeholder="Ask '+esc(emp.name)+'…" aria-label="Message to '+esc(emp.name)+'"><button type="button">Send</button></div>';
  bar.parentNode.insertBefore(dock, bar.nextSibling);

  let histP = null;   // this dock's history load (TD-121)
  const loadHist = () => { if (!histP) histP = hydrateHistory(layer.id, dock.querySelector('.emsgs')).catch(() => false); return histP; };
  const showChat = (on) => {
    dock.style.display = on ? 'block' : 'none';
    if (panel.classList) panel.classList.toggle('chat-open', on);
    chip.setAttribute('aria-expanded', String(on));
    if (on){
      // Lane 4b: load this area's saved conversation the first time it's opened (honest fallback).
      loadHist();
    }
  };
  chip.onclick = () => { const on = dock.style.display==='none'; keepChat(on); showChat(on); if (on && chatWide()) input.focus(); };
  const shut = dock.querySelector('.chat-x');
  if (shut) shut.onclick = () => { keepChat(false); showChat(false); chip.focus(); };
  if (panel.classList) panel.classList.remove('chat-open');

  const msgs = dock.querySelector('.emsgs');
  const input = dock.querySelector('.einput input');
  const send = async () => {
    const v = input.value; if (!v || !v.trim()) return; input.value='';
    // TD-121: the saved conversation loads first (it is started here if the dock was never opened), so this message
    // lands after it on screen and continues that thread instead of opening a second one
    await cappedHistory(loadHist());
    msgs.insertAdjacentHTML('beforeend','<div class="emsg u">'+escd(v)+'</div>');
    // A view-edit command ("add a late-fee column", "undo") is handled locally (the reply waits for its save, S-2) —
    // it reshapes the tile view, not a question for the advisor.
    if (parseViewCommand(v)){
      msgs.insertAdjacentHTML('beforeend','<div class="emsg a">'+(await handleLayerMessage(layer, emp, v))+'</div>');
      msgs.scrollTop=msgs.scrollHeight; return;
    }
    // Otherwise ask the live area advisor (falls back to the honest stub when signed out / offline).
    const pid = 'lpend-'+(new Date().getTime());
    msgs.insertAdjacentHTML('beforeend','<div class="emsg a" id="'+pid+'" aria-busy="true">&hellip;</div>');
    msgs.scrollTop=msgs.scrollHeight;
    let html; try { html = await layerAgentReply(layer, emp, v); } catch(e){ html = layerReply(layer, emp, v); }
    const el = document.getElementById(pid);
    if (el){ el.innerHTML = html; if (el.removeAttribute) el.removeAttribute('aria-busy'); } else msgs.insertAdjacentHTML('beforeend','<div class="emsg a">'+html+'</div>');
    msgs.scrollTop=msgs.scrollHeight;
  };
  dock.querySelector('.einput button').onclick = send;
  input.addEventListener('keydown', e => { if (e.key==='Enter') send(); });

  const cw = dock.querySelector('.echips');
  (layer.chips||[]).forEach(c => {
    const b = document.createElement('button'); b.type='button'; b.className='echip'; b.textContent=c;
    b.onclick = () => { input.value=c; send(); };
    cw.appendChild(b);
  });
  if (chatWide() && chatKept()) showChat(true);      // room for both: the chat stands beside the tile
}

/* ── the chat column: beside the page where there is room, the whole screen on a phone ── */
const CHAT_KEY = 'fl_chat';
function chatWide(){ try { return !!(window.matchMedia && window.matchMedia('(min-width:1280px)').matches && document.body.classList.contains('shell')); } catch(e){ return false; } }
function chatKept(){ try { return localStorage.getItem(CHAT_KEY) !== 'closed'; } catch(e){ return true; } }
function keepChat(on){ if (!chatWide()) return; try { localStorage.setItem(CHAT_KEY, on ? 'open' : 'closed'); } catch(e){} }
function dockGlobal(on){
  document.body.classList.toggle('chat-on', on);
  if (!on) return;
  if (!gInit) buildGlobal();
  drawLead();
  $('gov').setAttribute('role', 'complementary'); $('gov').setAttribute('aria-labelledby', 'gov-title');
}
// Inside an area the column offers that area's own employee first, with TARS one press away.
let gLead = null, gLeadKey = '', gWho = 'tars';
function drawLead(){
  let tabs = $('chat-tabs'), box = $('apanel');
  if (!tabs){
    tabs = document.createElement('div'); tabs.id = 'chat-tabs'; tabs.className = 'chat-tabs';
    box = document.createElement('div'); box.id = 'apanel'; box.className = 'panel';
    $('gov').insertBefore(tabs, $('gpanel')); $('gov').insertBefore(box, $('gpanel'));
  }
  const key = gLead ? gLead.id+'|'+gLead.employee.name : '';
  if (key !== gLeadKey || box.children.length === 0){
    gLeadKey = key; gWho = gLead ? 'lead' : 'tars';
    box.innerHTML = gLead ? '<div class="pbar"></div>' : '';
    if (gLead){
      injectLayerEmployee(box, gLead);
      if (box.querySelector('.empchat').style.display === 'none') box.querySelector('.empchip').onclick();
      box.querySelector('.chat-x').onclick = () => $('gclose').onclick();
    }
  }
  const name = (TENANT && TENANT.global_agent && TENANT.global_agent.name) || 'TARS';
  tabs.hidden = !gLead;
  tabs.innerHTML = gLead ? [['lead', gLead.employee.name], ['tars', name]].map(x =>
    '<button type="button" data-who="'+x[0]+'" aria-pressed="'+(gWho === x[0])+'">'+esc(x[1])+'</button>').join('') : '';
  tabs.querySelectorAll('button').forEach(b => { b.onclick = () => { gWho = b.getAttribute('data-who'); drawLead(); chatFocus(); }; });
  box.hidden = gWho !== 'lead'; $('gpanel').hidden = gWho === 'lead';
}
function chatFocus(){ const i = gWho === 'lead' ? document.querySelector('#apanel .einput input') : $('ginput'); if (i) i.focus(); }
// Called by the board once a person is signed in and the frame is drawn. lead: the area's tile whose employee answers.
function autoDock(signedIn, lead){
  gLead = lead && lead.employee && lead.employee.name !== ((TENANT && TENANT.global_agent && TENANT.global_agent.name) || 'TARS') ? lead : null;
  if (document.body.classList.contains('chat-on')) drawLead();
  const on = !!signedIn && chatWide() && chatKept();
  if (on !== document.body.classList.contains('chat-on')) dockGlobal(on);
}

/* ── global TARS chat ── */
let gInit = false;
function buildGlobal(){
  const g = (TENANT && TENANT.global_agent) || { name:'TARS', role:'company-wide employee' };
  $('gpanel').innerHTML =
    '<div class="pbar"><div class="pbar-l"><button class="back" type="button" id="gclose">← Close</button>'+
    '<div class="ptitle" id="gov-title" style="display:flex;align-items:center;gap:9px"><span class="empav" aria-hidden="true" style="width:26px;height:26px">'+esc(g.avatar||'T')+'</span> '+esc(g.name||'TARS')+'</div></div></div>'+
    memLine(false)+
    '<div class="empchat">'+
      '<div class="eh"><span class="empav" aria-hidden="true">'+esc(g.avatar||'T')+'</span><div><div class="nm">'+esc(g.name||'TARS')+'</div><div class="ro">'+esc(g.role||'')+'</div></div></div>'+
      '<div class="emsgs" id="gmsgs" role="log" aria-live="polite"><div class="emsg a">'+esc(g.intro||'Hi — I’m your company-wide employee. What do you need?')+'</div></div>'+
      '<div class="echips" id="gchips"></div>'+
      '<div class="einput"><input id="ginput" placeholder="Talk to '+esc(g.name||'TARS')+'…" aria-label="Message to '+esc(g.name||'TARS')+'"><button type="button" id="gsend">Send</button></div>'+
    '</div>';
  const msgs = $('gmsgs'), input = $('ginput');
  const send = async () => {
    const v = input.value; if (!v || !v.trim()) return; input.value='';
    await historyReady('all');   // TD-121: a message sent while the saved thread loads waits for it, then continues it
    msgs.insertAdjacentHTML('beforeend','<div class="emsg u">'+escd(v)+'</div>');
    if (handleSetup(v)) { msgs.scrollTop=msgs.scrollHeight; return; }   // Phase 3: setup runs as the user, not the read-only advisor
    const pid = 'gpend-'+(new Date().getTime());
    msgs.insertAdjacentHTML('beforeend','<div class="emsg a" id="'+pid+'" aria-busy="true">&hellip;</div>');
    msgs.scrollTop=msgs.scrollHeight;
    let html; try { html = await globalReply(v); } catch(e){ html = globalStubReply(v); }
    const el = document.getElementById(pid);
    if (el){ el.innerHTML = html; if (el.removeAttribute) el.removeAttribute('aria-busy'); } else msgs.insertAdjacentHTML('beforeend','<div class="emsg a">'+html+'</div>');
    msgs.scrollTop=msgs.scrollHeight;
  };
  $('gsend').onclick = send;
  input.addEventListener('keydown', e => { if (e.key==='Enter') send(); });
  // back on the board: what she may see is read again. W6-09: through the board's hideOverlay when it is there, so the
  // dialog lets go too (focus back on what opened it); without the board, as before.
  $('gclose').onclick = () => {
    if (document.body.classList && document.body.classList.contains('chat-on') && chatWide()){ keepChat(false); dockGlobal(false); const t = $('tars-btn'); if (t) t.focus(); return; }
    if (typeof window.hideOverlay === 'function') window.hideOverlay('gov');
    else { $('gov').classList.remove('on'); document.body.style.overflow=''; if (window.FLDialog) window.FLDialog.close($('gov')); }
    if (typeof window.recheckAccess === 'function') window.recheckAccess();
  };
  const cw = $('gchips');
  (g.chips||[]).forEach(c => { const b=document.createElement('button'); b.type='button'; b.className='echip'; b.textContent=c; b.onclick=()=>{ input.value=c; send(); }; cw.appendChild(b); });
  gInit = true;
  // Lane 4b: on a fresh build (i.e. a new page load), reload the global TARS thread from memory.
  startHistory('all', $('gmsgs'));
}
// W6-09: #gov opens as a dialog labelled by its title, focus on the message box: through the board's showOverlay when it
// is there, else straight through FLDialog, else as before.
function openGlobal(){
  if (chatWide() && !(document.getElementById('ov') && $('ov').classList.contains('on'))){ keepChat(true); dockGlobal(true); chatFocus(); return; }
  if (!gInit) buildGlobal();
  if (document.body.classList && document.body.classList.contains('shell')) drawLead();
  if (typeof window.showOverlay === 'function') { window.showOverlay('gov'); if (gWho === 'lead') chatFocus(); return; }
  $('gov').classList.add('on'); window.scrollTo(0,0); document.body.style.overflow='hidden';
  if (window.FLDialog) window.FLDialog.open($('gov'), { labelledBy: 'gov-title', initialFocus: '#ginput' });
}

// ── Phase 3 setup actions (TARS-assisted mode) ─────────────────────────────────
// The setup chips EXECUTE here, as the signed-in user, via window.FLSetup — they do NOT go to the
// read-only advisor (that "I can't run setup, I'm read-only" dead-end is the bug this fixes). Create
// entities · turn areas on · hire/skip employees · file to Document Navigator — the SAME engine
// manual mode uses (so the two modes are interchangeable). Free-form questions still fall through to
// the advisor (globalReply). This is the write-capable user-driven path; the advisor stays read-only.
function FL(){ return window.FLSetup || null; }
function aBubble(html){ var m=$('gmsgs'); if(!m) return null; m.insertAdjacentHTML('beforeend','<div class="emsg a">'+html+'</div>'); m.scrollTop=m.scrollHeight; return m.lastElementChild; }
function setGchips(arr){
  var c=$('gchips'); if(!c) return; c.innerHTML='';
  (arr||[]).forEach(function(t){ var b=document.createElement('button'); b.type='button'; b.className='echip'; b.textContent=t;
    b.onclick=function(){ var i=$('ginput'), s=$('gsend'); if(i&&s){ i.value=t; s.click(); } }; c.appendChild(b); });
}
// Hire or skip, per area: FLSetup.hireArea asks the server's hire route first when signed in (owner-only there) and
// says a refusal in the server's own words with nothing changed; it writes the hire flag only — nothing is billed.
function paintHire(b, msg){
  var fl=FL(); if(!fl){ b.innerHTML='Sign in to the Command Center to manage employees.'; return; }
  var areas=fl.areas().filter(function(a){ return a.employee && !a.employee.always; });
  var busy=false;
  b.innerHTML='Hire or skip an area’s employee — change anytime, independent of setup:<div class="setup-emprows">'+
    areas.map(function(a){ var h=a.hire;
      return '<div class="setup-emprow"><span><b>'+escd(a.employee.name)+'</b> <span class="su-dim">· '+escd(a.label)+'</span></span>'+
        '<span class="setup-emprow-btns"><button type="button" class="echip'+(h==='hire'?' on':'')+'" data-hire="'+esc(a.id)+'">'+(h==='hire'?'✓ Hired':'Hire')+'</button> '+
        '<button type="button" class="echip'+(h==='skip'?' on':'')+'" data-skip="'+esc(a.id)+'">'+(h==='skip'?'✓ Manual':'Skip')+'</button></span></div>';
    }).join('')+
    '</div><div class="su-dim" style="margin-top:6px">Hiring records the employee as hired on your account. Nothing is billed — billing for employees isn’t turned on. The tiles always work by hand.</div>'+
    '<div class="su-dim setup-mini-msg" role="status">'+esc(msg||'')+'</div>';
  var run=function(btn, g, val){
    if(busy) return; busy=true; btn.disabled=true;
    var m=b.querySelector('.setup-mini-msg'); if(m) m.textContent='Saving…';
    Promise.resolve(fl.hireArea(g, val)).then(function(r){ paintHire(b, (r && r.msg) || ''); },
      function(){ paintHire(b, 'Nothing was saved — something went wrong. Try again.'); });
  };
  b.querySelectorAll('[data-hire]').forEach(function(btn){ btn.onclick=function(){ var g=btn.getAttribute('data-hire'); run(btn, g, fl.areaHire(g)==='hire'?null:'hire'); }; });
  b.querySelectorAll('[data-skip]').forEach(function(btn){ btn.onclick=function(){ var g=btn.getAttribute('data-skip'); run(btn, g, fl.areaHire(g)==='skip'?null:'skip'); }; });
}
// owner profiles filed by ANY setup form in this page session, by normalised name — a re-opened chip never files the
// same person twice (the per-form ledger below covers retries inside one form)
// name- and code-keyed maps are prototype-free: a company or owner named "Constructor" / "__proto__" is an ordinary key
var OWNER_FILED=Object.create(null), OWNER_MAYBE=Object.create(null), OWNER_NOTED=Object.create(null);   // MAYBE: a send of that owner got no reply · NOTED: Document Navigator owner notes filed (by record id)
var OWNER_IDS=Object.create(null);   // owner name -> the record id this page filed, found or advised for it (a rename made in Personal Information keeps the tie)
var OWNER_SEEN=Object.create(null);  // record id -> the name Personal Information gave it when last read (said when it cannot be read now)
var OWNER_BY=Object.create(null), FORM_SEQ=0;   // record id -> the setup form that filed it (another form's filing is never claimed as this form's)
var OWNER_SETTLED=Object.create(null);          // record id -> claimed after a no-reply send, not from a 201 echo (it may be one added by hand)
var OWNER_GONE=Object.create(null);             // record id -> the last readable Personal Information list did not have it: removed there
var ENT_BY=Object.create(null);                 // company id -> the setup form whose send created it (another form's company is never claimed by a no-reply settle)
// zero-width / format characters never make a different (or a blank) company: stripped from every typed name
var ZW_RE=/[\u00AD\u180E\u200B-\u200D\u2060\uFEFF]/g;
function cleanName(v){ return String(v==null?'':v).replace(ZW_RE,'').trim(); }
// The walkthrough derives each entity's CODE (the permanent natural key an FK web references) from the
// typed name; the server prefixes an owner's code with the account namespace (t<sha8>_). Shown BEFORE
// saving so a typo is caught while it is still a name, not a key (TD-239).
function deriveCode(name){
  // EXACTLY the deployed derivation for any name with A–Z/0–9 (trim edge underscores, then cut to 40), so a name the
  // walkthrough stored before keeps its code and a re-run gets FL's 409 instead of a second company (review round 14).
  // One difference, by design: an invisible character INSIDE a name (zero-width, soft hyphen) is dropped by cleanName
  // before this runs, where the deployed walkthrough turned it into "_" (round 27, a known exotic difference)
  var c=String(name||'').toUpperCase().replace(/[^A-Z0-9]+/g,'_').replace(/^_+|_+$/g,'').slice(0,40);
  if(c) return c;
  // no A–Z / 0–9 at all: a key derived from the NAME (FNV-1a), so a name keeps its key at any line position and two
  // names never share one by position (review round 4: a positional ENTITY_<n> made retries and edits collide)
  var s=cleanName(name).toLowerCase().replace(/\s+/g,' '), h=0x811c9dc5;   // the ledger's key: spacing or an invisible character never makes a second company
  for(var j=0;j<s.length;j++){ h^=s.charCodeAt(j); h=Math.imul(h,0x01000193)>>>0; }
  return 'ENTITY_'+('000000'+(h&0xFFFFFF).toString(16).toUpperCase()).slice(-6);
}
function codeIsFallback(name){ return !String(name||'').toUpperCase().replace(/[^A-Z0-9]+/g,''); }
function handleSetup(v){
  var t=(v||'').trim().toLowerCase().replace(/[’‘]/g,"'").replace(/[—–]/g,'-');
  var is=function(s){ return t === s.toLowerCase().replace(/[’‘]/g,"'").replace(/[—–]/g,'-'); };
  var fl=FL();

  if (is('I’ll set up manually') || /set up manually|do it manually/.test(t)){
    aBubble('👍 Click any area on your board to set it up — one click turns it on (data optional, fill it later). I’m here whenever you want me to take over.');
    return true;
  }
  if (is('Finish setup') || /finish setup|i'?m done|complete setup|done with setup/.test(t)){
    var offF = (fl && fl.offlineRefusal) ? fl.offlineRefusal() : '';
    if (offF){ aBubble(esc(offF)); return true; }   // refused before anything is sent
    var doneB = aBubble('🎉 <b>Setup complete</b> — your board is live. The areas you turned on are colored in; switch on any of the rest anytime by clicking them. What do you want to do first?');
    setGchips([]);
    if (fl) Promise.resolve(fl.completeSetup()).then(function(r){
      if (r && !r.ok && r.msg && doneB) doneB.insertAdjacentHTML('beforeend', '<div class="su-dim" style="margin-top:6px">'+esc(r.msg)+'</div>');
    });
    return true;
  }
  if (is('Set up my business & entities') || /(set ?up|setup).*(business|entit)|business (and|&) entit/.test(t)){
    if (!entityStepOpen()){ aBubble(entityStepClosed()); return true; }   // no company offered to someone not given access
    var b=aBubble('Let’s capture your business and people. Your business (an LLC) becomes an <b>entity</b>; the owner is filed under <b>Personal Information</b>. Add any other entities one per line.'+
      '<div class="setup-mini">'+
        '<label class="setup-mini-l" for="su-biz">Business / primary entity name (LLC)</label><input class="setup-mini-in" id="su-biz" placeholder="e.g. Rivergate Holdings LLC">'+
        '<label class="setup-mini-l" for="su-owner">Owner name (the person)</label><input class="setup-mini-in" id="su-owner" placeholder="e.g. Pat Rivergate">'+
        '<label class="setup-mini-l" for="su-ents">Other entities — one per line (optional)</label><textarea class="setup-mini-in" id="su-ents" rows="2" placeholder="Rivergate North LLC&#10;Rivergate South LLC"></textarea>'+
        '<div class="su-dim" id="su-codes"></div>'+
        '<label class="su-dim" style="display:flex;gap:6px;align-items:flex-start;margin-top:4px"><input type="checkbox" id="su-subs" style="margin-top:2px" disabled><span>The other entities are subsidiaries of the primary business — sets their <b>Parent entity</b> to it. Their ownership % stays <b>not established</b> until you set it in Legal → Entities (only 100.00 consolidates). <span id="su-subs-note">Enter the primary business first.</span></span></label>'+
        '<button type="button" class="echip on" id="su-biz-go">Create &amp; file</button>'+
        '<div class="setup-mini-msg su-dim" id="su-biz-msg"></div>'+
      '</div>');
    var go=b.querySelector('#su-biz-go');
    var endingEl=null;   // the honest ending, one bubble per attempt (a retry replaces it)
    // TD-239: the code each name becomes is shown BEFORE anything is saved, and can be CORRECTED there — a typo in a name
    // is no longer a typo in the permanent key. Keyed by the line's name key (nkey, below): CODE_RAW is what the person
    // typed in the code box, CODE_FIX the code it saves as (A–Z, 0–9 and _, cut to 40 — the shape the walkthrough always
    // sends). A line already settled by an earlier click (stored, found, refused…) shows its code and no box: its code is
    // what the server has. A box left blank (or with no A–Z/0–9) goes back to the suggested code.
    var CODE_RAW=Object.create(null), CODE_FIX=Object.create(null), shownNames=[];
    var cleanCode=function(v){ return String(v==null?'':v).toUpperCase().replace(/[^A-Z0-9]+/g,'_').replace(/^_+|_+$/g,'').slice(0,40); };
    // a line whose earlier send got no reply keeps the code it was sent with: it may be on the server under that code, and
    // a different code would make a second company (rounds 35-38)
    var sentBlind=function(n){ var L=(typeof LEDGER!=='undefined' && LEDGER) ? LEDGER[nkey(n)] : null; return (L && (L.noReply || L.maybeStored) && L.code) ? L : null; };
    var codeFor=function(n){ var L=sentBlind(n); if(L) return L.code; var f=CODE_FIX[nkey(n)]; return f || deriveCode(n); };
    // live: the codes these names will become, before anything is saved. codesOnly: a code box is being typed in — the
    // boxes stay as they are (focus and caret kept) and only the warnings and the "saves as" notes are redrawn
    var previewCodes=function(codesOnly){
      codesOnly = codesOnly === true;
      var biz=cleanName(b.querySelector('#su-biz').value);
      var ents=(b.querySelector('#su-ents').value||'').split('\n').map(cleanName).filter(Boolean);
      var names=[]; if(biz) names.push(biz); ents.forEach(function(n){ names.push(n); });
      var cb=b.querySelector('#su-subs'), note=b.querySelector('#su-subs-note');
      if(cb){ cb.disabled=!biz; if(!biz) cb.checked=false; if(note) note.textContent=biz?'':'Enter the primary business first.'; }
      var box=b.querySelector('#su-codes'); if(!box) return;
      if(!names.length){ box.innerHTML=''; return; }
      var codes=names.map(function(n){ return codeFor(n); });
      // a line this form already stored is permanent: say so, and that editing it adds a company (the ledger is the form's, declared below)
      var storedOf=function(n,i){ var L=(typeof resolveL==='function') ? resolveL(nkey(n), codes[i], n) : null; return (L && L.row && !L.removed) ? L.row : null; };
      // a line a click already settled without storing it is never offered as "the code it becomes": found in Legal → Entities,
      // removed since, or not created — the summary says which (round 29)
      var settledOf=function(n,i){ var L=(typeof resolveL==='function') ? resolveL(nkey(n), codes[i], n) : null; if(!L) return null;
        if(L.row && L.removed) return { code:L.row.code||codes[i], tag:'removed in Legal → Entities — see the summary' };
        if(L.row) return null;
        if(L.state==='exists' && !(L.many && !L.existing)) return { code:(L.existing && L.existing.code)||L.heldCode||codes[i], tag:'already in Legal → Entities' };
        if(L.state==='gone' || L.state==='exists') return { code:codes[i], tag:(L.noReply ? 'not confirmed' : 'not created')+' — see the summary' };   // a send of it got no reply: it may have created it (round 38)
        if(L.state==='refused') return { code:codes[i], tag:'refused by the server — not sent again' };   // round 30
        if(L.state==='unconfirmed') return { code:codes[i], tag:'saved without a confirmation — check Legal → Entities' };
        return null; };
      var foundOf=function(n,i){ if(storedOf(n,i)) return false; var s_=settledOf(n,i); return !!(s_ && s_.tag==='already in Legal → Entities'); };   // a line a click found in Legal → Entities
      // replay the click's own rule, in order: a line is skipped when its code or its name key matches an earlier line
      // that was NOT skipped — so the warning names exactly the lines the click will skip
      var pvCodes=Object.create(null), pvKeys=Object.create(null), dupAt=Object.create(null), skippedLines=[], clashLines=[], same=(typeof sameName==='function') ? sameName : function(){ return true; };
      names.forEach(function(n,i){ var k=nkey(n), c=codes[i];
        if(pvKeys[k] || (pvCodes[c] && same(pvCodes[c], n))){ skippedLines.push(esc(n)+' ('+esc(c)+')'); dupAt[i]=1; return; }
        if(!pvCodes[c]) pvCodes[c]=n; pvKeys[k]=1; });
      // the 40-character clash as the click meets it (round 31): a line the click would SEND cannot be created when another company
      // of this list HOLDS the cut code (stored under it, found under it, saved without a confirmation — wherever it sits) or an
      // earlier line it sends TAKES it first; a line found under another code, removed, refused or not created takes no code
      var bare=function(x){ x=String(x||''); return /^t[0-9a-f]{8}_/.test(x) ? x.slice(10) : x; };
      var holdsCode=function(n,i){ var L=(typeof resolveL==='function') ? resolveL(nkey(n), codes[i], n) : null; if(!L) return false;
        if(L.row) return !L.removed && bare(L.row.code)===codes[i];
        if(L.state==='unconfirmed') return true;
        return L.state==='exists' && !L.named && !(L.many && !L.existing) && bare((L.existing && L.existing.code) || L.heldCode || codes[i])===codes[i]; };
      var holder=Object.create(null), taker=Object.create(null);
      names.forEach(function(n,i){ if(!dupAt[i] && !holder[codes[i]] && holdsCode(n,i)) holder[codes[i]]=n; });
      names.forEach(function(n,i){ if(dupAt[i] || storedOf(n,i) || settledOf(n,i)) return; var c=codes[i], h=holder[c] || taker[c];
        if(h && !same(h, n)){ clashLines.push(esc(n)+' ('+esc(c)+')'); return; }
        if(!taker[c]) taker[c]=n; });
      var fallback=codes.filter(function(c,i){ return codeIsFallback(names[i]) && !CODE_FIX[nkey(names[i])] && !storedOf(names[i],i) && !foundOf(names[i],i); });   // a stored or found line is permanent: never ask to rename it (round 30)
      var anyStored=names.some(function(n,i){ return !!storedOf(n,i) || foundOf(n,i); });
      // the note beside a code box: what the typed code saves as, when that is not exactly what is in the box
      var asNote=function(n){ var k=nkey(n), raw=CODE_RAW[k];
        if(raw===undefined || raw==='') return '';
        if(!CODE_FIX[k]) return 'needs a letter or digit — the suggested code is used';
        return raw===CODE_FIX[k] ? 'your code' : 'saves as '+esc(CODE_FIX[k]); };
      var warnHtml=(anyStored ? 'Stored names and codes are permanent here — editing a stored line adds a new company. ' : 'The code is permanent — correct it here, before saving. ')+'You can also add the company in Legal → Entities, where you choose the code.'+
        (skippedLines.length ? ' <span class="su-err">Will not save — same code or name as an earlier line: '+skippedLines.join(', ')+'.</span>' : '')+
        (clashLines.length ? ' <span class="su-err">Same code as another line — a code keeps only the first 40 characters of a name (or was typed the same), so this walkthrough can create only one of them: '+clashLines.join(', ')+'. Give the other its own code here, or add it in Legal → Entities.</span>' : '')+
        (fallback.length ? ' <span class="su-err">A name with no A–Z letters or 0–9 digits falls back to '+esc(fallback[0])+' — other characters are dropped from the code. Type a code for it here, give it a Latin name, or choose the code in Legal → Entities.</span>' : '');
      if(codesOnly && box.querySelector('.su-code-warn') && shownNames.join('\n')===names.join('\n')){
        box.querySelector('.su-code-warn').innerHTML=warnHtml;
        box.querySelectorAll('.su-code-as').forEach(function(sp){ var i=+sp.getAttribute('data-i'); if(names[i]!==undefined) sp.innerHTML=asNote(names[i]); });
        return;
      }
      shownNames=names.slice();
      box.innerHTML='Codes these names become — permanent keys (an owner account&rsquo;s prefix, t…_, is added on save; the summary shows the stored key):'+
        '<div class="su-code-list">'+names.map(function(n,i){ var r=storedOf(n,i), st=r ? null : settledOf(n,i);
          if(r) return esc(n)+' → <b>'+esc(r.code||codes[i])+'</b> <span class="su-dim">stored</span>';
          if(st) return esc(n)+' → <b>'+esc(st.code)+'</b> <span class="su-dim">'+st.tag+'</span>';
          if(sentBlind(n)) return esc(n)+' → <b>'+esc(codes[i])+'</b> <span class="su-dim">sent without a reply — kept as sent</span>';
          var k=nkey(n), val=(CODE_RAW[k]!==undefined && CODE_RAW[k]!=='') ? CODE_RAW[k] : codes[i];
          return esc(n)+' → <input type="text" class="setup-mini-in su-code" data-i="'+i+'" value="'+esc(val)+'" maxlength="60" aria-label="'+esc('Code for '+n)+'" style="display:inline-block;width:auto;min-width:14ch;padding:2px 6px;margin:2px 0;font-weight:700"> <span class="su-dim su-code-as" data-i="'+i+'">'+asNote(n)+'</span>';
        }).join('<br>')+'</div>'+
        '<div class="su-code-warn">'+warnHtml+'</div>';
    };
    ['#su-biz','#su-ents'].forEach(function(sel){ var el=b.querySelector(sel); if(el) el.addEventListener('input', previewCodes); });
    // a correction typed into a code box (delegated: the boxes are redrawn when the names change)
    b.addEventListener('input', function(ev){
      var el=ev.target; if(!el || !el.classList || !el.classList.contains('su-code')) return;
      var n=shownNames[+el.getAttribute('data-i')]; if(n===undefined) return;
      var k=nkey(n), raw=String(el.value||'').trim(), fixed=cleanCode(raw);
      if(!raw || raw===deriveCode(n)){ delete CODE_RAW[k]; delete CODE_FIX[k]; }
      else { CODE_RAW[k]=raw; if(fixed) CODE_FIX[k]=fixed; else delete CODE_FIX[k]; }
      previewCodes(true);
    });
    var busy=false, done=false;
    // ACROSS ATTEMPTS (review rounds 1-4): ONE ledger per typed name — stored / exists / refused / failed / unconfirmed —
    // indexed by name AND by derived code (a stored row by code wins over a row-less entry by name), so a retry never
    // re-sends what is settled, the owner is filed once, and every sentence below states what the server echoed
    var LEDGER=Object.create(null), ORDER=[], BYCODE=Object.create(null), ASKED=Object.create(null), ownerRec=null, formId=++FORM_SEQ;
    // case, edge and internal whitespace, Unicode composition and a typographic apostrophe (a phone's smart punctuation, a
    // paste from a document) never make a second key — the owner record is matched by it (round 21)
    var nkey=function(name){ return cleanName(name).normalize('NFKC').replace(/[‘’‛ʼ′]/g,"'").toLowerCase().replace(/\s+/g,' '); };
    // the ledger entry for a typed name: its own entry if that one has a stored row, else the row this form stored under the
    // same code (another spelling), else its own entry (exists / refused / failed), else none
    // two names that share a code are the same company unless the code cannot tell: a symbol-only name's ENTITY_<hex> is a hash
    // (round 5), and a code cut at 40 characters is shared by names that differ after the cut (round 19) — then the uncut
    // derivation (or, for a hash, the name) must match
    var fullCode=function(name){ return String(name||'').toUpperCase().replace(/[^A-Z0-9]+/g,'_').replace(/^_+|_+$/g,''); };
    var sameName=function(a, b){ if(codeIsFallback(b)) return nkey(a)===nkey(b); var fa=fullCode(a), fb=fullCode(b); return fa===fb || (fa.length<=40 && fb.length<=40); };   // symmetric: a code exactly 40 long is not a longer name cut to it (round 26)
    var namesMatch=function(a, b){ return codeIsFallback(b) ? nkey(a)===nkey(b) : fullCode(a)===fullCode(b); };   // the same legal name, whatever code it is stored under
    var resolveL=function(k, code, name){
      var Lk=LEDGER[k], own=BYCODE[code];
      if(Lk && Lk.row) return Lk;
      if(own && (own.row || (own.settled && own.existing && own.state==='exists')) && sameName(own.name, name)) return own;   // the row this form stored under the same code (another spelling), or a no-reply send found there (round 36)
      return Lk||null;
    };
    var sameCompany=function(row, name){ return !!row && sameName(row.name, name); };   // a looked-up row is the typed company
    var lockForm=function(text){
      ['#su-biz','#su-owner','#su-ents','#su-subs'].forEach(function(sel){ var el=b.querySelector(sel); if(el) el.disabled=true; });
      var box=b.querySelector('#su-codes'); if(box) box.innerHTML=text;   // the preview no longer invites edits
    };
    var storedRows=function(){ var seen=Object.create(null), out=[]; ORDER.forEach(function(k){ var r=LEDGER[k].row; if(r && !LEDGER[k].removed && !seen[r.id]){ seen[r.id]=1; out.push(r); } }); return out; };   // a row removed in Legal → Entities is not counted
    var knownRows=function(){ return ORDER.map(function(k){ return LEDGER[k].row||LEDGER[k].existing; }).filter(Boolean); };   // stored here, or looked up
    // Personal Information's owner records (personal_info), or null when they could not be read
    var listOwners=async function(){
      try{ var r=(window.flRecords && flRecords.listX) ? await flRecords.listX('personal_info') : null; return (r && r.ok && Array.isArray(r.data)) ? r.data : null; }
      catch(e){ return null; }
    };
    // the ONE company this caller can see whose code is CODE or t<sha8>_CODE; two candidates = not looked up (never guess)
    var findExisting=async function(code){
      try{
        if(!(window.flEntities && flEntities.listX)) return null;
        var r=await flEntities.listX(); var rows=(r && r.ok && Array.isArray(r.data)) ? r.data : [];
        var cands=rows.filter(function(x){ var c=String((x&&x.code)||''); return c===code || (/^t[0-9a-f]{8}_/.test(c) && c.slice(10)===code); });
        return (cands.length===1 && cands[0] && cands[0].id) ? cands[0] : null;
      }catch(e){ return null; }
    };
    var plural=function(k, one, many){ return k===1 ? one : many; };
    var namesOf=function(rows){ var nm=rows.map(function(r){ return '<b>'+esc((r && (r.name||r.code))||'a company')+'</b>'; }); return nm.length<=1 ? (nm[0]||'') : nm.slice(0,-1).join(', ')+' and '+nm[nm.length-1]; };
    go.onclick=async function(){
      if(busy || done) return;                                   // guard: one row set per submission, no double-write
      var offE=(window.flOffline && flOffline.refusal) ? flOffline.refusal() : '';
      if(offE){ b.querySelector('#su-biz-msg').innerHTML='<span class="su-err">'+esc(offE)+'</span>'; return; }   // refused before anything is sent; the form keeps what was typed
      // the form may have been drawn under an older fact, or with no session: at the click, with a session, the fact is
      // read again for the session that will be sent, and nothing is created for a person who may not create here
      if(window.flApi && flApi.authed && flApi.authed()){
        var msg0=b.querySelector('#su-biz-msg');
        busy=true; go.disabled=true; if(msg0) msg0.textContent='Checking…';   // a second click while the fact is read is not a second submission; the read ends within its limit (TD-266 R1A1-2)
        var gate=(window.flAccess && flAccess.mayCreateNow) ? await flAccess.mayCreateNow('more') : { ok:false, a:null };
        busy=false; go.disabled=false; if(msg0) msg0.textContent='';
        if(!gate.ok){
          // a session that ended under the form is not "not open to your account": say what happened (TD-266 R1A1-1)
          var closed=(gate.a && gate.a.kind==='signed-out') ? esc('Your session ended — sign in again; nothing was saved.') : entityStepClosed(gate.a)+' '+esc('Nothing was saved.');
          b.querySelector('#su-biz-msg').innerHTML='<span class="su-err">'+closed+'</span>'; return;
        }
      }
      var biz=cleanName(b.querySelector('#su-biz').value);
      var owner=cleanName(b.querySelector('#su-owner').value);
      var ents=(b.querySelector('#su-ents').value||'').split('\n').map(cleanName).filter(Boolean);
      var msg=b.querySelector('#su-biz-msg');
      if(!biz && !owner && !ents.length){ msg.innerHTML='<span class="su-err">Enter a business name, an owner, or at least one entity.</span>'; return; }
      if(!fl){ msg.innerHTML='<span class="su-err">Sign in to the Command Center to save these.</span>'; return; }
      busy=true; go.disabled=true; msg.textContent='Saving…';
      b.querySelectorAll('.su-code').forEach(function(el){ el.disabled=true; });   // the codes are fixed for this click (the preview redraws them after it)
      var authed = !!(window.flApi && flApi.authed && flApi.authed());
      // The business NAME is an entity, not a profile — it (plus any extras) goes to the entities table.
      var allEnts=[]; if(biz) allEnts.push(biz); ents.forEach(function(n){ allEnts.push(n); });
      var subs=!!(biz && b.querySelector('#su-subs') && b.querySelector('#su-subs').checked);   // Parent entity only — never ownership
      var rec=function(name, code){ var k=nkey(name); if(!LEDGER[k]){ LEDGER[k]={ name:name, code:code, row:null, state:'', st:0, existing:null, unverified:false }; ORDER.push(k); } return LEDGER[k]; };
      // THIS click's primary, resolved from the ledger by the name in the field now (never a row from an earlier name)
      var primary=null, primaryExisting=false, primaryStatus=0, primaryMaybe=false, primaryFailed=false, primaryGoneKind='', primaryGoneRow=null, primaryNoHolder=false, primaryMany=null, pk=biz?nkey(biz):null, pcode=biz?codeFor(biz):null;
      // rows stored by an EARLIER attempt are reported (and skipped) as Legal → Entities has them NOW — the user may have followed
      // the ending's advice there in between: one read of the list refreshes their Parent and Ownership, and a row it no
      // longer has was removed there (rounds 15-16)
      var refreshFailed=false, frowsOk=false, freshIds=Object.create(null);   // freshIds: rows whose Parent and Ownership a read of THIS click gave (round 26)
      // every company this caller can see INCLUDING those removed in Legal → Entities, read at most once per click (null: unreadable).
      // FL keeps a removed company's code, so a 409 means "exists" or "was removed" — only this read tells them apart (round 18)
      var allRows, listAll=async function(){ if(allRows!==undefined) return allRows; try{ var ar=(window.flApi && flApi.callX) ? await flApi.callX('GET', '/api/entities?include_inactive=true') : null; allRows=(ar && ar.ok && Array.isArray(ar.data)) ? ar.data : null; }catch(e){ allRows=null; } return allRows; };
      var activeRows, listActive=async function(){ if(activeRows!==undefined) return activeRows; try{ var lr=(window.flEntities && flEntities.listX) ? await flEntities.listX() : null; activeRows=(lr && lr.ok && Array.isArray(lr.data)) ? lr.data : null; }catch(e){ activeRows=null; } return activeRows; };
      var byCode=function(rows, code){ return rows.filter(function(x){ var xc=String((x&&x.code)||''); return xc===code || (/^t[0-9a-f]{8}_/.test(xc) && xc.slice(10)===code); }); };
      // a 409's code this walkthrough cannot use for the typed company, or null (the typed company holds it, or nothing can tell):
      // { row, kind } — 'removed': the wider read shows the typed company removed in Legal → Entities (active:false); 'clash':
      // another company holds the code (rounds 18-19); 'absent': no company with that code is in this caller's lists
      // a company in Legal → Entities with the typed NAME under ANOTHER code — added there with a code chosen there, as this walkthrough
      // advises for a code it cannot use — is the typed company (round 20); two of them cannot be told apart, so neither is assumed
      var namedAll=function(rows, code, name){
        if(rows.some(function(x){ return x && x.active!==false && byCode([x], code).length && sameCompany(x, name); })) return [];   // the typed company holds its own code: that is the one (round 22)
        return rows.filter(function(x){ return x && x.active!==false && namesMatch(x.name, name) && !byCode([x], code).length; }); };
      var namedIn=function(rows, code, name){ var m=namedAll(rows, code, name); return m.length===1 ? m[0] : null; };
      // one failed read of the default list never switches the name check off for the click: the read that includes removed
      // companies answers it too (namedAll keeps active rows only) (round 27)
      var namedOf=async function(code, name){ var rows=await listActive(); if(!rows) rows=await listAll(); return rows ? namedIn(rows, code, name) : null; };
      // the typed name listed MORE THAN ONCE under other codes is in Legal → Entities — never "removed", "absent" or "add it again",
      // whatever holds its derived code; which one is meant cannot be told (round 24)
      var namedKind=function(rows, code, name){ var m=namedAll(rows, code, name); return m.length===1 ? { row:m[0], kind:'named' } : m.length>1 ? { row:null, rows:m, kind:'many' } : null; };
      var goneOf=async function(code, name){
        // the typed name found in Legal → Entities (once, or more than once) answers first — whatever holds its code (round 32)
        var rows=await listAll(), c, nm, ownClash=function(){ var own=byCode(storedRows(), code).filter(function(x){ return !sameCompany(x, name); }); return own.length===1 ? { row:own[0], kind:'clash' } : null; };
        var early=rows || await listActive(); nm=early ? namedKind(early, code, name) : null; if(nm) return nm;
        // a company this form stored under the code — possibly earlier in this very click, after the lists were read — holds it (round 21)
        var oc=ownClash(); if(oc) return oc;
        if(rows){ c=byCode(rows, code); if(c.length!==1) return c.length ? null : { row:null, kind:'absent', wide:true }; if(!sameCompany(c[0], name)) return { row:c[0], kind:'clash' }; return c[0].active===false ? { row:c[0], kind:'removed' } : null; }
        rows=await listActive(); if(!rows) return null; c=byCode(rows, code);
        return !c.length ? { row:null, kind:'absent' } : (c.length===1 && !sameCompany(c[0], name)) ? { row:c[0], kind:'clash' } : null;
      };
      if(ORDER.some(function(k){ return LEDGER[k].row || LEDGER[k].existing; })){
        var fr=null; try{ fr=(window.flEntities && flEntities.listX) ? await flEntities.listX() : null; }catch(e){ fr=null; }
        var frows=(fr && fr.ok && Array.isArray(fr.data)) ? fr.data : null, nowById=Object.create(null);
        if(frows){
          activeRows=frows; frowsOk=true;   // this click's read of Legal → Entities: a 409 below is checked against it when the wider read fails
          frows.forEach(function(x){ if(x && x.id){ nowById[x.id]=x; freshIds[x.id]=1; } });
          var syncRow=function(r){ var f=r && nowById[r.id]; if(f){ r.parent_entity_id=f.parent_entity_id||null; if('ownership_pct' in f) r.ownership_pct=f.ownership_pct; } return !!f; };
          ORDER.forEach(function(k){ var L=LEDGER[k]; if(L.row){ if(syncRow(L.row)){ L.removed=false; if('parent_entity_id' in nowById[L.row.id]) L.unverified=false; } else L.removed=true; } else if(L.existing && !syncRow(L.existing)){ L.existing=null; if(L.named){ L.named=false; L.state=''; } } });   // a looked-up company no longer listed is never a parent: looked up afresh below (one found by its name is not this line's any more: the line is new again)
        } else if(storedRows().length) refreshFailed=true;
      }
      // a send of this form that got no reply is settled by the next read of Legal → Entities: the company under the code it was
      // sent with, with its name, that the read just before that send did not list, is FOUND — never re-sent, never "already
      // existed". Who saved it cannot be told: the send that got no reply, or the user in Legal → Entities since (the summary
      // sends them there, and the tile can suggest the same code) — so it is never claimed or counted as created (rounds 35-36)
      var settledNow=[];
      if(ORDER.some(function(k){ var L=LEDGER[k]; return L.maybeStored && !L.row && L.absentAtSend; })){
        var mrows=await listActive(); if(!mrows) mrows=await listAll();
        if(mrows) ORDER.forEach(function(k){ var L=LEDGER[k]; if(!(L.maybeStored && !L.row && L.absentAtSend)) return;
          var h=byCode(mrows, L.code).filter(function(x){ return x && x.active!==false; });
          if(h.length!==1 || !sameCompany(h[0], L.name) || (h[0].id && ENT_BY[h[0].id] && ENT_BY[h[0].id]!==formId)) return;
          if(ORDER.some(function(k2){ return LEDGER[k2].row && LEDGER[k2].row.id===h[0].id; })) return;   // another line of this form stored it (another spelling): not this send's
          L.state='exists'; L.existing=h[0]; L.settled=true; L.named=false; L.many=null; L.maybeStored=false;
          if(h[0].id) freshIds[h[0].id]=1;
          if(!(BYCODE[L.code] && BYCODE[L.code]!==L && BYCODE[L.code].row && !BYCODE[L.code].removed)) BYCODE[L.code]=L;   // a respelled line finds it by its code
          settledNow.push(L); });
      }
      // a company the server said EXISTS may have been removed in Legal → Entities since (or already was): never a Parent target,
      // never "check its Parent" — the read that includes removed companies tells (round 18)
      // a line found BY NAME never sent its code: its company is the row found, which the refresh above keeps or drops — never
      // classified by a code it never sent (round 23: a second same-named company added by hand made it "taken")
      if(ORDER.some(function(k){ return LEDGER[k].state==='exists' && !LEDGER[k].row && !LEDGER[k].named; })){
        for(var gi=0; gi<ORDER.length; gi++){ var GL=LEDGER[ORDER[gi]], gr=(GL.state==='exists' && !GL.row && !GL.named) ? await goneOf(GL.conflictCode||GL.code, GL.name) : null; if(GL.state==='exists' && !GL.row && !GL.named) GL.many=(gr && gr.kind==='many') ? gr.rows : null;
          if(gr && gr.kind==='many'){ GL.existing=null; }   // more than once: no ACTIVE holder of the code is the typed company, so a row looked up earlier is not it any more — never a Parent (round 28); told so below, looked at afresh every click
          else if(gr && gr.kind==='named'){ GL.existing=gr.row; GL.named=true; freshIds[gr.row.id]=1; } else if(gr){ GL.state='gone'; GL.goneRow=gr.row; GL.goneKind=gr.kind; GL.existing=null; }
          else if(GL.state==='exists' && !GL.row && !GL.named && GL.existing && !freshIds[GL.existing.id]){   // still the company looked up: its Parent and Ownership as the read just made has them (round 26)
            var lr=Array.isArray(allRows) ? allRows : Array.isArray(activeRows) ? activeRows : null, fx=lr ? lr.filter(function(x){ return x && x.id===GL.existing.id; })[0] : null;
            if(fx){ GL.existing.parent_entity_id=fx.parent_entity_id||null; if('ownership_pct' in fx) GL.existing.ownership_pct=fx.ownership_pct; freshIds[fx.id]=1; }
          } }
      }
      var pr = pk ? resolveL(pk, pcode, biz) : null;
      if(pr){
        if(pr.row && pr.removed){ primaryStatus='removed'; if(subs) primaryFailed=true; }   // removed in Legal → Entities since this form created it
        else if(pr.row){ primary=pr.row; }
        else if(pr.state==='exists' && pr.many && !pr.existing){ primaryStatus='many'; primaryMany=pr.many; if(subs) primaryFailed=true; }   // listed more than once: which one cannot be told
        else if(pr.state==='exists'){ if(!pr.existing){ var px_=await findExisting(pr.code); pr.existing=sameCompany(px_, pr.name) ? px_ : null; if(pr.existing && pr.existing.id) freshIds[pr.existing.id]=1; } if(pr.existing){ primary=pr.existing; primaryExisting=true; } else { primaryStatus=409; if(subs) primaryFailed=true; } }
        else if(pr.state==='gone'){ primaryStatus='gone'; primaryGoneKind=pr.goneKind||'absent'; primaryGoneRow=pr.goneRow||null; if(subs) primaryFailed=true; }   // a code this walkthrough cannot use
        else if(pr.state==='refused'){ primaryStatus=pr.st||403; if(subs) primaryFailed=true; }
        else if(pr.state==='unconfirmed'){ primaryStatus='unconfirmed'; if(subs) primaryFailed=true; }
      }
      var entCreated=0, failedNow=[], unconfirmedNow=[], goneNow=[], namedNow=[], manyNow=[], skippedStored=0, skippedExists=0, skippedRefused=0, skippedUnconfirmed=0, dupInList=0, skippedRemoved=0, seenCodes=Object.create(null), seenKeys=Object.create(null);
      for(var i=0;i<allEnts.length;i++){
        var name=allEnts[i], k=nkey(name), code=codeFor(name);   // the code the preview showed — corrected there, or derived (TD-239)
        if(seenKeys[k] || (seenCodes[code] && sameName(seenCodes[code], name))){ dupInList++; continue; }   // a later line of THIS list repeating an earlier one (same name, or same code and company)
        if(!seenCodes[code]) seenCodes[code]=name; seenKeys[k]=true;   // another company of this list cut to the same code goes on: Legal → Entities and the server decide (round 21)
        var R=resolveL(k, code, name);                                      // by name, or by a code this form already stored
        // the typed name in Legal → Entities under another code is the typed company — never created a second time, never "add it
        // again" (round 20); a stored row, one looked up by its code, a refusal or an unconfirmed save is already settled
        var named=(R && ((R.row && !R.removed) || (R.existing && !R.named) || R.state==='refused' || R.state==='unconfirmed')) ? null : await namedOf(code, name);
        if(named){
          if(!R) R=rec(name, code); if(!R.row) R.state='exists'; R.existing=named; R.named=true; R.many=null; if(named.id) freshIds[named.id]=1; namedNow.push({ name:name, row:named });
          if(i===0 && biz){ primary=named; primaryExisting=true; primaryStatus=409; primaryFailed=false; primaryGoneKind=''; primaryGoneRow=null; primaryMany=null; }
          continue;
        }
        // a line found BY NAME whose row a list read in THIS click does not have was removed there (the start-of-click read may
        // have failed): it is not this line's company any more — never a Parent, looked at afresh like a new line. A row still
        // listed (the name now ambiguous) stays the line's company (round 25)
        var readNow=Array.isArray(activeRows) ? activeRows : Array.isArray(allRows) ? allRows : null;   // a read of this click: the default list, else the wider one
        if(R && R.named && R.existing && !R.row && readNow && !readNow.some(function(x){ return x && x.id===R.existing.id && x.active!==false; })){
          var goneNamed=R.existing; R.existing=null; R.named=false; R.state='';
          if(i===0 && biz && primary && primary.id===goneNamed.id){ primary=null; primaryExisting=false; primaryStatus=0; primaryFailed=false; }
        }
        if(R && R.row && R.removed){                                         // removed in Legal → Entities since: not sent again, not counted
          // ... unless the typed name is listed there more than once now: said so, never "add it again" (round 33)
          var nkR=readNow ? namedKind(readNow, code, name) : null;
          if(nkR && nkR.kind==='many'){ manyNow.push({ name:name, rows:nkR.rows }); if(i===0 && biz){ primaryStatus='many'; primaryMany=nkR.rows; primaryFailed=!!subs; } continue; }
          skippedRemoved++; continue; }
        if(R && R.row){ skippedStored++; if(i===0 && biz && !primary){ primary=R.row; primaryExisting=false; } continue; }   // stored by an earlier attempt: never sent again
        if(R && R.state==='gone'){                                           // a code this walkthrough cannot use — said, named, never sent
          // ... unless the typed name is listed in Legal → Entities more than once now: said so, never "add it again" (round 35, as round 33)
          var nkG=readNow ? namedKind(readNow, code, name) : null;
          if(nkG && nkG.kind==='many'){ R.state='exists'; R.many=nkG.rows; R.existing=null; manyNow.push({ name:name, rows:nkG.rows }); if(i===0 && biz){ primaryStatus='many'; primaryMany=nkG.rows; primaryGoneKind=''; primaryGoneRow=null; primaryFailed=!!subs; } continue; }
          goneNow.push({ name:name, code:R.conflictCode||code, row:R.goneRow||null, kind:R.goneKind||'absent' }); continue; }
        if(R && R.state==='exists' && R.many && !R.existing){ manyNow.push({ name:name, rows:R.many }); continue; }   // listed more than once under other codes
        if(R && R.state==='exists'){ if(settledNow.indexOf(R)<0) skippedExists++; continue; }   // the server said it exists: a retry cannot create it (one settled this click is said once, below)
        if(R && R.state==='refused'){ skippedRefused++; continue; }         // refused (403): a retry cannot change that
        if(R && R.state==='unconfirmed'){ skippedUnconfirmed++; continue; } // saved without a record in the reply: re-sending would duplicate or 409
        var payload={ code:code, name:name, legal_form:'LLC', primary_bank:'' };   // no bank asked here: blank stays blank, never the server's guessed default (PG4)
        if(subs && i>0 && primary && primary.id) payload.parent_entity_id=primary.id;
        var res=null, st=0, okNoRecord=false, tokBefore=!!(window.flApi && flApi.authed && flApi.authed());
        // a symbol-only name the deployed walkthrough stored before was keyed ENTITY_<line number>: a company under that key
        // with this name already exists, so it is not created again under the name-stable key (review round 14)
        var legacy=null;
        if(codeIsFallback(name) && !CODE_FIX[k]){ var lg=await findExisting('ENTITY_'+(i+1)); if(lg && nkey(lg.name)===k) legacy=lg; }
        try{
          if(legacy){ st=409; }
          else if(window.flEntities && flEntities.createX){ var r=await flEntities.createX(payload); st=(r && r.status)||0; res=(r && r.ok && r.data && typeof r.data==='object' && !Array.isArray(r.data)) ? r.data : null; okNoRecord=!!(r && r.ok && !res); }   // status-carrying: 409 exists · 403 refused · 0 no response
          else { res=await fl.createEntity(payload); }
        }catch(e){ res=null; }
        R=rec(name, code); R.code=code; R.st=st;
        if(!(BYCODE[code] && BYCODE[code]!==R && BYCODE[code].row && !BYCODE[code].removed)) BYCODE[code]=R;   // never hide another company's stored row under its code
        // status 0 cannot be split on the client into "sent" and "not sent" (offline, a refresh that cleared the token, another
        // tab signing out, a lost reply): with a token at the send it is an UNKNOWN — it may or may not be on the server — and
        // that stays sticky for the row; only a send with no token at all is certainly not sent (fl-api returns before fetch)
        var sent=!!st || tokBefore;
        if(!st && tokBefore && !res && !okNoRecord){
          // the read this click made before the send listed no company under its code: one there later, with its name, was saved
          // by this send or added since — the next click settles it as found (rounds 35-36)
          if(readNow && !byCode(readNow, code).length && !byCode(storedRows(), code).length) R.absentAtSend=true;
          R.maybeStored=true; R.noReply=true;   // noReply is sticky: a later settle, removal or 409 never makes this form's "created" certain (round 38)
        }
        // sticky per CODE: a send WITH a parent that succeeded or whose outcome is unknown may have filed it under that parent
        if(payload.parent_entity_id && (res || okNoRecord || (!st && sent))) ASKED[code]=true;
        if(res){
          R.row=res; R.state='stored'; R.unverified=!!(payload.parent_entity_id && !('parent_entity_id' in res));   // asked for a parent, echo did not say
          R.createdParent=res.parent_entity_id||null;   // the parent it was CREATED with (a later edit in the tile is not "from an earlier attempt")
          if(res.id) ENT_BY[res.id]=formId;
          entCreated++;
          if(i===0 && biz){ primary=res; primaryExisting=false; }
          fl.fileToDocNav(name+' — entity formation','entity','entities');
        } else if(okNoRecord){
          R.state='unconfirmed'; unconfirmedNow.push({ name:name, code:code, status:st });
          if(i===0 && biz){ primaryStatus='unconfirmed'; if(subs) primaryFailed=true; }
        } else if(st===409){
          R.state='exists'; if(legacy){ R.existing=legacy; R.conflictCode=legacy.code; }   // the stored key is shown in the summary; a later click classifies the code the 409 came from
          var mine=null, ex=null;
          if(i===0 && biz){
            ex=legacy || await findExisting(code); if(!sameCompany(ex, name)) ex=null; if(ex && ex.id) freshIds[ex.id]=1;   // a legacy ENTITY_<n> row was read in this click too
            mine=ex ? storedRows().filter(function(x){ return x.id===ex.id; })[0] : null;   // the "existing" row is one this form stored
            if(mine){ R.row=mine; R.state='stored'; primary=mine; primaryExisting=false; }
            else if(ex){ R.existing=ex; primary=ex; primaryExisting=true; primaryStatus=409; }
            else { primaryStatus=409; if(subs) primaryFailed=true; }
          }
          var g409=(!mine && !ex && !legacy) ? await goneOf(code, name) : null;   // a code this walkthrough cannot use: removed, another company's, or not listed
          if(g409 && g409.kind==='named'){ R.existing=g409.row; R.named=true; namedNow.push({ name:name, row:g409.row }); if(i===0 && biz){ primary=g409.row; primaryExisting=true; primaryStatus=409; primaryFailed=false; } }   // the typed name under another code
          else if(g409 && g409.kind==='many'){ R.many=g409.rows; manyNow.push({ name:name, rows:g409.rows }); if(i===0 && biz){ primaryStatus='many'; primaryMany=g409.rows; primaryFailed=!!subs; } }   // listed more than once (round 24)
          // FL answers ANY insert failure with 409: when even the read that includes removed companies has no company with the code,
          // the first such 409 is a failed send, retried like any other; refused AGAIN, the code is taken by a company out of this
          // account's reach, and the line says so. Without that read, a removed company may hold it: told at once (round 22)
          else if(g409 && g409.kind==='absent' && g409.wide && !R.noHolder){ R.noHolder=true; R.state='failed'; failedNow.push({ name:name, code:code, status:409, noHolder:true }); if(i===0 && biz){ primaryNoHolder=true; if(subs) primaryFailed=true; } }
          else if(g409){ R.state='gone'; R.goneRow=g409.row; R.goneKind=g409.kind; goneNow.push({ name:name, code:code, row:g409.row, kind:g409.kind }); if(i===0 && biz){ primaryStatus='gone'; primaryGoneKind=g409.kind; primaryGoneRow=g409.row; } }
          else if(!mine) failedNow.push({ name:name, code:code, status:st });
        } else {
          failedNow.push({ name:name, code:code, status:st, maybe:!!R.maybeStored });
          if(st===403){ R.state='refused'; if(i===0 && biz){ primaryStatus=403; if(subs) primaryFailed=true; } }
          else { R.state='failed'; if(i===0 && biz){ primaryStatus=st; primaryMaybe=!!R.maybeStored; if(subs) primaryFailed=true; } }
        }
      }
      // a line that failed while a later line of this click took its cut code: a retry cannot create it — it is a clash with that
      // line, said now (round 22)
      failedNow=failedNow.filter(function(f){
        if(f.status===403 || (f.status===409 && !f.noHolder)) return true;
        var h=byCode(storedRows(), f.code).filter(function(x){ return !sameCompany(x, f.name); });
        if(h.length!==1) return true;
        // the typed name in Legal → Entities first: found once — a retry finds it by name; more than once — said so (round 32)
        var rd=Array.isArray(allRows) ? allRows : Array.isArray(activeRows) ? activeRows : null, nk=rd ? namedKind(rd, f.code, f.name) : null;
        if(nk && nk.kind==='named') return true;
        if(nk && nk.kind==='many'){ var FM_=LEDGER[nkey(f.name)]; if(FM_){ FM_.state='exists'; FM_.many=nk.rows; FM_.maybeStored=false; } manyNow.push({ name:f.name, rows:nk.rows });
          if(pk && nkey(f.name)===pk){ primaryStatus='many'; primaryMany=nk.rows; primaryMaybe=false; primaryNoHolder=false; }
          return false; }
        var FL_=LEDGER[nkey(f.name)]; if(FL_){ FL_.state='gone'; FL_.goneKind='clash'; FL_.goneRow=h[0]; FL_.maybeStored=false; }   // the code is that line's: this one is not under it
        goneNow.push({ name:f.name, code:f.code, row:h[0], kind:'clash' });
        if(pk && nkey(f.name)===pk){ primaryStatus='gone'; primaryGoneKind='clash'; primaryGoneRow=h[0]; primaryMaybe=false; primaryNoHolder=false; }
        return false;
      });
      // The OWNER (a person) is the personal_info record — NOT the business name — and FL does not deduplicate personal_info.
      // Whenever an owner is typed, Personal Information is listed and, when it can be read, it decides: the owner typed is
      // matched by name (never filed twice), a record this form filed is re-located by id (a rename or a removal made there
      // is seen), and an earlier send of this form that got no reply is settled. When it cannot be read, the page session's
      // memory decides, and an owner that may already be filed is held — never re-sent blind.
      var ownerSavedNow=false, ownerSkipped=false, ownerRenamed=false, ownerDup=null, ownerDupSettled=false, ownerFound=false, foundLabel=null, filedAs=null, filedAsStale=false, renameUnchecked=false, ownerMaybe=[], ownerStatus=0, pendFound=null;
      var noteOwner=function(rec, label){ var k=(rec && rec.id) || ('name:'+nkey(label)); if(!OWNER_NOTED[k]){ OWNER_NOTED[k]=1; fl.fileToDocNav(label+' — owner profile','personal-info','personal-information'); } };
      var sendOwner=async function(){
        var orec=null, otok=!!(window.flApi && flApi.authed && flApi.authed()), opay={ kind:'personal_info', label:owner, details:{ role:'Owner' }, retention:'7yr' };
        try {
          if(window.flApi && flApi.callX){ var orr=await flApi.callX('POST', '/api/admin-records', opay); ownerStatus=(orr && orr.status)||0; orec=(orr && orr.ok) ? (orr.data || {}) : null; }   // status-carrying
          else { orec=await fl.createRecord(opay); }
        } catch(e){ orec=null; }
        if(orec){ ownerRec={ label:owner, rec:orec, mine:true }; OWNER_FILED[ok_]={ label:owner, rec:orec }; if(orec.id){ OWNER_IDS[ok_]=orec.id; OWNER_SEEN[orec.id]=owner; OWNER_BY[orec.id]=formId; } delete OWNER_MAYBE[ok_]; ownerSavedNow=true; noteOwner(orec, owner); }
        else if(!ownerStatus && otok){ ownerRec={ label:owner, rec:null, mine:true, maybe:true, absentAtSend:!!olist, seenAtSend:Object.keys(OWNER_SEEN).filter(function(id){ return nkey(OWNER_SEEN[id])===ok_; }) }; OWNER_MAYBE[ok_]={ label:owner, seen:ownerRec.seenAtSend, absent:!!olist }; ownerMaybe.push({ label:owner }); }   // no reply: may be filed (absentAtSend: the list read just before showed no record of this name)
      };
      if(owner){
        var ok_=nkey(owner), pend=(ownerRec && ownerRec.maybe) ? ownerRec.label : null;   // pend: this form's earlier send that got no reply
        var prevId=OWNER_IDS[ok_];                                                          // the record this page tied to this name before this click
        var olist=await listOwners();
        (olist||[]).forEach(function(x){ if(x && x.id) OWNER_SEEN[x.id]=x.label; });
        if(olist){                                                                          // the list is the truth for EVERY tie the page holds, not only this name's:
          var present=Object.create(null); olist.forEach(function(x){ if(x && x.id) present[x.id]=1; });   // a record it no longer has was removed there (round 18)
          Object.keys(OWNER_SEEN).forEach(function(id){ if(present[id]) delete OWNER_GONE[id]; else OWNER_GONE[id]=1; });
          // a tie whose record is gone moves to a record the same list has under that name (one of two identical records removed
          // there); with none, the tie goes (round 24)
          var twinOf=function(k){ return olist.filter(function(x){ return x && x.id && nkey(x.label)===k; })[0] || null; };
          Object.keys(OWNER_FILED).forEach(function(k){ var f=OWNER_FILED[k]; if(f && f.rec && f.rec.id && !present[f.rec.id]){ OWNER_GONE[f.rec.id]=1; var tw=twinOf(k); if(tw) OWNER_FILED[k]={ label:tw.label, rec:tw }; else delete OWNER_FILED[k]; } });
          Object.keys(OWNER_IDS).forEach(function(k){ if(!present[OWNER_IDS[k]]){ OWNER_GONE[OWNER_IDS[k]]=1; var tw=twinOf(k); if(tw) OWNER_IDS[k]=tw.id; else delete OWNER_IDS[k]; } });
        }
        var byName=function(l){ var k=nkey(l); return (olist||[]).filter(function(x){ return x && nkey(x.label)===k; })[0] || null; };
        var byId=function(id){ return id ? ((olist||[]).filter(function(x){ return x && x.id===id; })[0] || null) : null; };
        if(olist){
          if(pend){                                                                          // settle this form's no-reply send
            var pk2=nkey(pend), ph=byName(pend), wasAbsent=!!ownerRec.absentAtSend, seenAt=ownerRec.seenAtSend||[]; delete OWNER_MAYBE[pk2]; ownerRec=null;   // settled by NAME only
            // every record of that name is one this page read BEFORE the send: the send filed nothing — never "remove it there" about
            // a record that was already there (round 29)
            // ... nor about a record ANOTHER setup form filed (its 201 echo told this page so) (round 30)
            var preOnly=(olist||[]).filter(function(x){ return x && nkey(x.label)===pk2; }).every(function(x){ return x.id && ((!wasAbsent && seenAt.indexOf(x.id)>=0) || (OWNER_BY[x.id] && OWNER_BY[x.id]!==formId)); });
            if(ph){
              OWNER_FILED[pk2]={ label:pend, rec:ph }; if(ph.id) OWNER_IDS[pk2]=ph.id;
              // the list read just before that send had no record of this name, so the one there now is this form's own filing
              // (a later corrected spelling is told to replace it there, never filed a second time); otherwise it is only "a record named …"
              var otherForm=!!(ph.id && OWNER_BY[ph.id] && OWNER_BY[ph.id]!==formId);          // another setup form filed it after this send
              if(wasAbsent && !otherForm){ ownerRec={ label:ph.label||pend, rec:ph, mine:true }; if(ph.id){ OWNER_BY[ph.id]=formId; OWNER_SETTLED[ph.id]=1; } noteOwner(ph, ph.label||pend); }
              else if(pk2===ok_){ if(!preOnly) noteOwner(ph, ph.label||pend); }   // a record that was there before the send is no filing of it: no second note (round 32)
              else if(!preOnly) pendFound=pend;
            }
          }
          var mineNow=!!(ownerRec && ownerRec.mine && !ownerRec.maybe);
          // this form's filing, as Personal Information has it now — by its id (a same-named record of someone else is not it)
          var own=mineNow ? ((ownerRec.rec && ownerRec.rec.id) ? byId(ownerRec.rec.id) : byName(ownerRec.label)) : null;
          if(mineNow && (!own || nkey(own.label)!==nkey(ownerRec.label))) delete OWNER_FILED[nkey(ownerRec.label)];   // removed or renamed there: that spelling is gone
          if(mineNow && !own) ownerRec=null;
          else if(own){ ownerRec={ label:own.label, rec:own, mine:true }; OWNER_FILED[nkey(own.label)]={ label:own.label, rec:own }; if(own.id) OWNER_IDS[nkey(own.label)]=own.id; }   // remember it under the name it has now
          var hit=(own && nkey(own.label)===ok_) ? own : byName(owner);
          var tied=OWNER_IDS[ok_] ? byId(OWNER_IDS[ok_]) : null;                            // the record this page tied to this name, wherever it is now
          if(OWNER_IDS[ok_] && !tied) delete OWNER_IDS[ok_];                                 // removed in Personal Information: the tie is gone
          if(hit){
            if(prevId && prevId===hit.id) ownerSkipped=true;                                 // the record this page tied to this name
            else { ownerFound=true; foundLabel=hit.label || owner; }
            if(OWNER_MAYBE[ok_]){ var mb_=OWNER_MAYBE[ok_]; delete OWNER_MAYBE[ok_]; if(!(mb_.seen && !mb_.absent && hit.id && mb_.seen.indexOf(hit.id)>=0)) noteOwner(hit, owner); }   // another form's no-reply send may have filed it — not a record that send's page had read before it (round 32)
            if(own && own.id!==hit.id){ ownerDup=own.label; ownerDupSettled=!!OWNER_SETTLED[own.id]; }   // this form's filing is a second record of the owner
            OWNER_FILED[ok_]={ label:owner, rec:hit }; if(hit.id) OWNER_IDS[ok_]=hit.id;
            ownerRec=own ? { label:own.label, rec:own, mine:true } : { label:owner, rec:hit, mine:false };   // only this form's own filing outlives a new owner
          }
          else if(tied){                                                                     // this page filed (or was told of) this owner; Personal Information names the record differently now
            ownerSkipped=true; filedAs=tied.label;
            if(own && own.id!==tied.id){ ownerDup=own.label; ownerDupSettled=!!OWNER_SETTLED[own.id]; }
            if(!own) ownerRec={ label:tied.label, rec:tied, mine:false };
          }
          else if(own){ ownerRenamed=true; ownerRec={ label:own.label, rec:own, mine:true }; if(own.id) OWNER_IDS[ok_]=own.id; }   // this form filed another spelling that is still there: replace it there (another chip must not file this name)
          else await sendOwner();
        } else {
          // Personal Information could not be read: the page session decides
          if(ownerRec && ownerRec.rec && ownerRec.rec.id && OWNER_GONE[ownerRec.rec.id]) ownerRec=null;   // a later read (by any setup form) showed it removed
          if(pend && nkey(pend)!==ok_) ownerMaybe.push({ label:pend, unchecked:true });   // the earlier spelling is still unknown: said, never dropped
          if(OWNER_FILED[ok_]){
            ownerSkipped=true;
            if(ownerRec && ownerRec.mine && !ownerRec.maybe && nkey(ownerRec.label)!==ok_){ ownerDup=ownerRec.label; ownerDupSettled=!!(ownerRec.rec && OWNER_SETTLED[ownerRec.rec.id]); }
            if(!ownerRec) ownerRec={ label:OWNER_FILED[ok_].label, rec:OWNER_FILED[ok_].rec, mine:false };
          }
          else if(ownerRec && ownerRec.mine && !ownerRec.maybe && nkey(ownerRec.label)===ok_) ownerSkipped=true;   // the name this form's filing was last seen under
          else if(ownerRec && ownerRec.mine && !ownerRec.maybe && (!OWNER_IDS[ok_] || (ownerRec.rec && OWNER_IDS[ok_]===ownerRec.rec.id))){
            ownerRenamed=true; renameUnchecked=true; if(ownerRec.rec && ownerRec.rec.id) OWNER_IDS[ok_]=ownerRec.rec.id;   // advised for this record: another chip must not file this name
          }
          else if(OWNER_IDS[ok_]){                                                          // this page tied this name to a record it filed, found or advised for: never filed twice
            ownerSkipped=true; var seen=OWNER_SEEN[OWNER_IDS[ok_]]; if(seen && nkey(seen)!==ok_){ filedAs=seen; filedAsStale=true; }
          }
          else if((pend && nkey(pend)===ok_) || OWNER_MAYBE[ok_]) ownerMaybe.push({ label:owner, unchecked:true });   // may be filed, cannot check: never re-sent blind
          else await sendOwner();
        }
      }
      var ownerUnknown=!!owner && ownerMaybe.some(function(m){ return nkey(m.label)===nkey(owner); });   // the owner typed now may be filed
      var ownerSaved=!!(owner && (ownerSavedNow || ownerSkipped || ownerRenamed || ownerFound));
      if(entCreated) fl.activateArea('legal');   // Entities live in the Legal area
      if(entCreated && typeof window.recheckAccess === 'function') window.recheckAccess();   // the board follows: a first company is no longer "none yet"
      var nowAuthed=!!(window.flApi && flApi.authed && flApi.authed());
      // the STORED key of the company holding the code when this click read it (the preview and the summary show stored keys); kept
      // on the line so the preview drawn below shows it too (round 30)
      var heldCode=function(f){ var h=byCode(allRows || activeRows || [], f.code).filter(function(x){ return x && sameCompany(x, f.name); }); return h.length===1 ? h[0].code : f.code; };
      failedNow.forEach(function(f){ if(f.status===409 && !f.noHolder){ var L=LEDGER[nkey(f.name)]; if(L && !L.existing) L.heldCode=heldCode(f); } });
      var exists=failedNow.filter(function(f){ return f.status===409 && !f.noHolder; }), notAllowed=failedNow.filter(function(f){ return f.status===403; }), other=failedNow.filter(function(f){ return (f.status!==409 || f.noHolder) && f.status!==403; });
      // three buckets, used by BOTH the summary and the ending: unknown (may be on the server) · HTTP error · not sent
      var unknownRows=other.filter(function(f){ return f.maybe; }), httpRows=other.filter(function(f){ return !f.maybe && f.status; }), unsentRows=other.filter(function(f){ return !f.maybe && !f.status; });
      var expired=authed && !nowAuthed && (other.length>0 || (!!owner && !ownerSaved));   // a session that was alive at the click and is gone now (fl-auth cleared it)
      var stored=storedRows();
      var retryable=other.length + ((owner && !ownerSaved) ? 1 : 0);
      // lock when this form stored a company and nothing is left to retry, or when it only ever filed the owner; a click that stored
      // no company stays open so a mistyped (existing) name can be corrected — the owner is not filed again (ownerRec / OWNER_FILED)
      done=(retryable===0 && !expired && (stored.length>0 || (!!ownerRec && allEnts.length===0)));
      busy=false;
      if(done){
        var clean=!failedNow.length && !goneNow.length && !namedNow.length && !manyNow.length && !unconfirmedNow.length && !ownerRenamed && !ownerDup && !filedAs && !pendFound && !primaryFailed && (entCreated>0 || ownerSavedNow);   // THIS click saved something and nothing went wrong
        go.textContent=clean ? '✓ Saved' : '✓ Done';
        lockForm(stored.length ? (clean ? 'Saved' : 'Done')+' — the stored keys are in the summary below.' : ((ownerRenamed || ownerDup || filedAs || pendFound) ? 'Done — see the summary below.' : ownerSavedNow ? 'Saved.' : 'Nothing new to save — already filed.'));
      }
      else { go.disabled=false; try{ previewCodes(); }catch(e){} }   // the form stays open: the preview now marks the lines that are stored
      var out=[];
      if(entCreated) out.push('✅ Created '+entCreated+' entit'+plural(entCreated,'y','ies')+' in the entities table');
      if(settledNow.length) out.push(settledNow.map(function(L){ return esc(L.name); }).join(', ')+' '+plural(settledNow.length,'is','are')+' in Legal → Entities now — saved by '+plural(settledNow.length,'the send','the sends')+' that got no reply, or added there since; not sent again');
      if(skippedStored) out.push(skippedStored+' already stored by an earlier attempt — not sent again');
      if(skippedRemoved) out.push(skippedRemoved+' removed in Legal → Entities since this form created '+plural(skippedRemoved,'it','them')+' — not sent again');
      if(skippedExists) out.push(skippedExists+' already exist'+plural(skippedExists,'s','')+' — not sent again');
      if(skippedRefused) out.push(skippedRefused+' refused by the server earlier — not sent again');
      if(skippedUnconfirmed) out.push(skippedUnconfirmed+' saved earlier without a confirmation — not sent again; check Legal → Entities');
      if(dupInList) out.push(dupInList+' duplicate'+plural(dupInList,'','s')+' of an earlier line — skipped');
      if(ownerSavedNow) out.push('✅ Filed the owner under Personal Information');
      var dupClause=function(){ return !ownerDup ? '' : ownerDupSettled ? '; &ldquo;'+esc(ownerDup)+'&rdquo; is also in Personal Information — remove that duplicate there'
                                                       : '; this form also filed &ldquo;'+esc(ownerDup)+'&rdquo; — remove that duplicate in Personal Information'; };
      if(ownerFound) out.push('✅ The owner is in Personal Information — a record named &ldquo;'+esc(foundLabel || owner)+'&rdquo; is there; not filed again'+dupClause());
      if(pendFound) out.push('A record named &ldquo;'+esc(pendFound)+'&rdquo; is in Personal Information — if this form filed it under a mistyped name, remove it there');
      if(ownerSkipped) out.push('Owner already filed — not sent again'+(filedAs ? '; in Personal Information the record '+(filedAsStale ? 'was named &ldquo;'+esc(filedAs)+'&rdquo; when last checked (it cannot be checked now)' : 'is named &ldquo;'+esc(filedAs)+'&rdquo;')+' — if &ldquo;'+esc(owner)+'&rdquo; is right, remove &ldquo;'+esc(filedAs)+'&rdquo; there and add &ldquo;'+esc(owner)+'&rdquo; (records there cannot be renamed)' : '')+dupClause());
      if(ownerRenamed) out.push('The owner was already filed as &ldquo;'+esc(ownerRec.label)+'&rdquo; — not filed again. In Personal Information remove &ldquo;'+esc(ownerRec.label)+'&rdquo; and add &ldquo;'+esc(owner)+'&rdquo; (records there cannot be renamed)'+(renameUnchecked ? '; Personal Information could not be checked — if &ldquo;'+esc(owner)+'&rdquo; is already there, only remove &ldquo;'+esc(ownerRec.label)+'&rdquo;' : ''));
      // failures by what the server said (createX carries the status); an existing row's stored key when it was looked up
      if(exists.length) out.push('⚠️ '+exists.length+' already exist'+plural(exists.length,'s','')+' with the same code ('+exists.map(function(f){ var L=LEDGER[nkey(f.name)]; return esc((L && L.existing && L.existing.code) || heldCode(f)); }).join(', ')+') — not created again');
      if(namedNow.length) out.push('⚠️ '+namedNow.length+' '+plural(namedNow.length,'is','are')+' already in Legal → Entities under another code: '+namedNow.map(function(f){ return esc(f.name)+' ('+esc((f.row && f.row.code) || '')+')'; }).join(', ')+' — not created again');
      var codesOf=function(rows){ return (rows||[]).map(function(r){ return esc((r && r.code) || ''); }).join(', '); };
      if(manyNow.length) out.push('⚠️ '+manyNow.length+' '+plural(manyNow.length,'is','are')+' in Legal → Entities more than once, under other codes: '+manyNow.map(function(f){ return esc(f.name)+' ('+codesOf(f.rows)+')'; }).join('; ')+' — not created again; this walkthrough cannot tell which one you mean');
      // a 409 this walkthrough cannot resolve to the typed company (rounds 18-19). FL keeps CODES unique, never names: Legal → Entities
      // adds the company under a code chosen there, so the remedy never asks for another legal name
      var goneBy=function(kind){ return goneNow.filter(function(f){ return f.kind===kind; }); }, gR=goneBy('removed'), gA=goneBy('absent'), gC=goneBy('clash');
      var goneNames=function(g){ return g.map(function(f){ return esc(f.name); }).join(', '); }, goneCodes=function(g){ return g.map(function(f){ return esc((f.row && f.row.code) || f.code); }).join(', '); };
      if(gR.length) out.push('⚠️ '+gR.length+' '+plural(gR.length,'was','were')+' removed from Legal → Entities earlier: '+goneNames(gR)+' — '+plural(gR.length,'its code','their codes')+' ('+goneCodes(gR)+') '+plural(gR.length,'stays','stay')+' taken, so this walkthrough cannot create '+plural(gR.length,'it','them')+' again. Add '+plural(gR.length,'it','them')+' again in Legal → Entities, where you choose the code');
      if(gA.length) out.push('⚠️ '+gA.length+' '+plural(gA.length,'is','are')+' not in Legal → Entities: '+goneNames(gA)+' — '+plural(gA.length,'its code','their codes')+' ('+goneCodes(gA)+') '+plural(gA.length,'is','are')+' taken by a company removed there or out of this account&rsquo;s reach, so this walkthrough cannot create '+plural(gA.length,'it','them')+'. Add '+plural(gA.length,'it','them')+' in Legal → Entities, where you choose the code');
      if(gC.length) out.push('⚠️ '+gC.length+' could not be created: '+gC.map(function(f){ return esc(f.name)+' — its code ('+esc((f.row && f.row.code) || f.code)+') is already used by '+esc((f.row && (f.row.name || f.row.code)) || 'another company')+((f.row && f.row.active===false) ? ', which was removed from Legal → Entities' : ''); }).join('; ')+
        // the 40-character cause only when the holder's own name derives the same (cut) code — not for a code chosen by hand (round 28)
        (gC.some(function(f){ return f.row && f.row.name && deriveCode(f.row.name)===deriveCode(f.name); }) ? ' (a code keeps only the first 40 characters of a name)' : '')+'. Add '+plural(gC.length,'it','them')+' in Legal → Entities, where you choose the code');
      if(notAllowed.length) out.push('⚠️ '+notAllowed.length+' refused by the server (not allowed) — '+notAllowed.map(function(f){ return esc(f.name); }).join(', '));
      if(unconfirmedNow.length) out.push('⚠️ '+unconfirmedNow.length+' saved without a confirmation (the reply carried no record) — check '+plural(unconfirmedNow.length,'it','them')+' in Legal → Entities');
      // an unknown is never "Not saved" / "needs sign-in to persist": it may already be on the server
      var checkFirst=nowAuthed ? 'Check' : 'Sign in, then check';   // a click made signed out still says what unblocks it
      if(unknownRows.length) out.push('⚠️ '+unknownRows.length+' may already be on the server — a send got no reply: '+unknownRows.map(function(f){ return esc(f.name); }).join(', ')+'. '+checkFirst+' Legal → Entities before retrying');
      ownerMaybe.forEach(function(m){ out.push('⚠️ The owner &ldquo;'+esc(m.label)+'&rdquo; may already be filed — a send got no reply'+(m.unchecked ? ' and Personal Information could not be checked, so it was not sent again' : '')+'. '+checkFirst+' Personal Information before filing it again'); });
      if(expired){
        var notSaved=httpRows.concat(unsentRows).map(function(f){ return esc(f.name); }); if(owner && !ownerSaved && !ownerUnknown) notSaved.push('the owner');
        out.push('⚠️ Your session expired — sign in to the Command Center again'+(notSaved.length ? ', then retry. Not saved: '+notSaved.join(', ') : ''));
      } else {
        var httpPlain=httpRows.filter(function(f){ return !f.noHolder; }), httpNo=httpRows.filter(function(f){ return f.noHolder; });
        if(httpPlain.length) out.push('⚠️ '+httpPlain.length+' entit'+plural(httpPlain.length,'y','ies')+' failed ('+httpPlain.map(function(f){ return 'HTTP '+f.status; }).join(', ')+') — retry');
        if(httpNo.length) out.push('⚠️ '+httpNo.length+' refused by the server (HTTP 409), but no company in your lists has '+plural(httpNo.length,'its code','their codes')+': '+httpNo.map(function(f){ return esc(f.name); }).join(', ')+' — retry; if refused again, add '+plural(httpNo.length,'it','them')+' in Legal → Entities, where you choose the code');
        if(unsentRows.length) out.push('⚠️ '+unsentRows.length+' entit'+plural(unsentRows.length,'y','ies')+' '+plural(unsentRows.length,'needs','need')+' sign-in to persist');
        if(owner && !ownerSaved && !ownerUnknown) out.push('⚠️ Owner '+(ownerStatus===403 ? 'refused by the server (not allowed)' : ownerStatus ? 'didn’t save (HTTP '+ownerStatus+') — retry' : 'needs sign-in to persist'));
      }
      if(entCreated) out.push('Opened the <b>Legal</b> area (Entities lives there)');
      // the STORED keys, from the server's echoes, for every row this form stored — the account prefix is real and permanent; never the derived guess
      if(stored.length) out.push('Stored as '+stored.map(function(r){ return (r && r.code) ? '<code>'+esc(r.code)+'</code>' : '<span class="su-err">code not echoed — see Legal → Entities</span>'; }).join(' · '));
      msg.innerHTML=(out.join('. ')||'Nothing to save')+'.';
      // TD-239: this flow captures companies, not the structure between them — say so, in words, in its own bubble, and
      // point at the place that does (Parent, then Ownership %, in Legal → Entities). Every clause states a FACT about the
      // rows this form stored (under this primary · under an earlier parent · no parent yet) — never a guessed cause — plus
      // the rule the subsidiaries box follows. A retry REPLACES the ending and never erases it.
      var n=stored.length, pid=primary ? primary.id : null, pname=esc((primary&&primary.name)||biz||'');
      var unverifiedIds=Object.create(null); ORDER.forEach(function(k){ var L=LEDGER[k]; if(L.row && L.unverified) unverifiedIds[L.row.id]=1; });
      var others=stored.filter(function(r){ return !(pid && r.id===pid); });                                 // stored rows other than the primary itself
      var underCurrent=pid ? others.filter(function(r){ return r.parent_entity_id===pid; }) : [];
      var underOther=others.filter(function(r){ return !!r.parent_entity_id && r.parent_entity_id!==pid; });
      var topLevel=others.filter(function(r){ return !r.parent_entity_id && !unverifiedIds[r.id]; });
      var unverifiedN=others.filter(function(r){ return !!unverifiedIds[r.id]; }).length;
      var primaryMentioned=primaryExisting || (subs && primaryFailed);
      // only names still in the typed list, and only names that do not resolve to a row this form stored (by code, another spelling):
      // a line the user removed or renamed away is no longer theirs to act on
      var unresolved=function(k){ var r=resolveL(k, LEDGER[k].code, LEDGER[k].name); return !(r && r.row); };
      // the primary's own line is left out where its sentence names it — never ANOTHER company cut to the same 40 characters (round 29)
      var isPrimaryLine=function(k){ var L=LEDGER[k]; return k===pk || (L.code===pcode && sameName(L.name, biz)); };
      // a no-reply send found later under its code (settled above): never "already existed", never "the box did not change it" (round 36)
      var isSettled=function(L){ return !!(L && L.settled && L.state==='exists' && L.existing && !L.named && !L.row); };
      var primarySettled=!!(primaryExisting && primary && pr && isSettled(pr) && pr.existing.id===primary.id);
      var existsAll=ORDER.filter(function(k){ var L=LEDGER[k]; return L.state==='exists' && !isSettled(L) && seenKeys[k] && unresolved(k) && !(primaryMentioned && isPrimaryLine(k)); });
      var refusedAll=ORDER.filter(function(k){ return LEDGER[k].state==='refused' && seenKeys[k] && unresolved(k); }).length;
      // the primary is left out only where its own sentence names it (pReason runs in the ending that counts stored companies)
      var goneKeys=ORDER.filter(function(k){ var L=LEDGER[k]; return L.state==='gone' && seenKeys[k] && unresolved(k) && !(n>0 && primaryMentioned && isPrimaryLine(k)); });
      var goneNote=function(){
        var by=function(kind){ return goneKeys.filter(function(k){ return (LEDGER[k].goneKind||'absent')===kind; }).length; }, gr=by('removed'), ga=by('absent'), gc=by('clash'), t=[];
        if(gr) t.push(gr+' removed from Legal → Entities earlier '+plural(gr,'is','are')+' not counted — add '+plural(gr,'it','them')+' again there, where you choose the code.');
        if(ga) t.push(ga+' not in Legal → Entities '+plural(ga,'is','are')+' not counted — add '+plural(ga,'it','them')+' there, where you choose the code.');
        if(gc) t.push(gc+' whose code another company already uses '+plural(gc,'is','are')+' not counted — add '+plural(gc,'it','them')+' in Legal → Entities, where you choose the code.');
        return t.length ? ' <span class="su-dim">'+t.join(' ')+'</span>' : '';
      };
      var pReason=function(){
        if(primaryStatus==='many') return 'is in Legal → Entities more than once (under '+codesOf(primaryMany)+'), so this walkthrough cannot tell which one to file under';
        if(primaryStatus===409 && primaryNoHolder) return 'was refused by the server (HTTP 409), but no company in your lists has its code';
        if(primaryStatus===409) return 'already exists but could not be looked up';
        if(primaryStatus===403) return 'was refused by the server (not allowed) — this account cannot create it';
        if(primaryStatus==='removed') return 'was removed in Legal → Entities after this form created it';
        if(primaryStatus==='gone') return primaryGoneKind==='removed' ? 'was removed from Legal → Entities earlier, and its code stays taken, so this walkthrough cannot create it again'
          : primaryGoneKind==='clash' ? 'could not be created — its code is already used by <b>'+esc((primaryGoneRow && (primaryGoneRow.name || primaryGoneRow.code)) || 'another company')+'</b>'
          : 'is not in Legal → Entities, and its code is taken by a company removed there or out of this account&rsquo;s reach, so this walkthrough cannot create it';
        if(primaryStatus==='unconfirmed') return 'was saved without a confirmation from the server';
        if(primaryMaybe) return primaryStatus ? 'didn&rsquo;t save this time (HTTP '+primaryStatus+'), but an earlier send got no reply — it may already be on the server'
                                              : 'got no reply — it may or may not have reached the server';   // sticky: a send that got no reply may have saved it
        if(primaryStatus===401 && expired) return 'was rejected — your session expired';
        if(primaryStatus) return 'didn&rsquo;t save (HTTP '+primaryStatus+')';
        return authed ? 'was not sent — your session expired' : 'was not sent — sign in to the Command Center first';   // no token at the send: certainly not sent
      };
      var pAdvice=function(){
        if(primaryStatus==='many') return ' Set the Parents in Legal → Entities, on the one you mean.';
        if(primaryStatus===409 && primaryNoHolder) return ' Retry it; if it is refused again, add it in Legal → Entities, where you choose the code, then set the Parents there.';
        if(primaryStatus===409) return '';                                           // the clause below says: set its Parent to P
        if(primaryStatus===403) return ' Set the Parents in Legal → Entities once '+pname+' exists.';
        if(primaryStatus==='removed') return ' Add it again in Legal → Entities, where you choose the code, then set the Parents there.';
        if(primaryStatus==='gone') return ' Add it'+(primaryGoneKind==='removed' ? ' again' : '')+' in Legal → Entities, where you choose the code, then set the Parents there.';
        if(primaryStatus==='unconfirmed') return ' Check it in Legal → Entities, then set the Parents there.';
        if(primaryMaybe) return (expired || !nowAuthed ? ' Sign in again, then check' : ' Check')+' Legal → Entities before retrying it — it may already be there.';
        if(primaryStatus===401 && expired) return ' Sign in again, then retry it.';
        if(!primaryStatus) return authed ? ' Sign in again, then retry it.' : ' Sign in, then retry it.';
        return ' Retry it, then set the Parents in Legal → Entities.';
      };
      // the primary's OWN parent is a fact too (a row this form stored under an earlier primary, now typed as the primary)
      // a looked-up primary whose Parent no read of this click gave is shown as last seen — with the caveat (round 26)
      if(!frowsOk && primary && primaryExisting && primary.id && !freshIds[primary.id]) refreshFailed=true;
      // a parent is named from this form's rows, else from this click's read of Legal → Entities (round 23)
      var rowById=function(id){ return knownRows().filter(function(x){ return x.id===id; })[0] || (activeRows || []).filter(function(x){ return x && x.id===id; })[0] || null; };
      var pParentRow=(primary && primary.parent_entity_id) ? rowById(primary.parent_entity_id) : null;
      // "from an earlier attempt" only for a parent the row was CREATED with by this form (a Parent set later in the tile is not that)
      var ledgerOf=Object.create(null); ORDER.forEach(function(k){ var L=LEDGER[k]; if(L.row && L.row.id) ledgerOf[L.row.id]=L; });
      var fromEarlier=function(r){ var L=r && ledgerOf[r.id]; return !!(L && L.createdParent!==undefined && L.createdParent===(r.parent_entity_id||null)); };
      // a parent with the same name as the company under it, or as the primary, is named with its code — "P LLC is filed under
      // P LLC" says nothing (two same-named companies; round 24-2)
      var parentLabel=function(p, names){ if(!p) return 'another company'; var nm=p.name||p.code; return (p.code && p.name && names.some(function(n){ return n && nkey(n)===nkey(p.name); })) ? nm+' ('+p.code+')' : nm; };
      var pFact=(primary && primary.parent_entity_id && (pParentRow || !primaryExisting))
        ? '<b>'+pname+'</b> is filed under <b>'+esc(parentLabel(pParentRow, [primary.name||biz]))+'</b>'+((!primaryExisting && fromEarlier(primary)) ? ' from an earlier attempt' : '')+'.' : null;
      // a parent the user can pick for the top-level rows — never while the primary itself has a parent (that advice could name its own ancestor: a cycle)
      var target=(primary && primary.parent_entity_id) ? null : primary ? pname
        : ((subs && primaryFailed && primaryStatus===409 && !primaryNoHolder && !(pcode && ASKED[pcode]) && !(pr && pr.code && ASKED[pr.code]) && !(pk && LEDGER[pk] && ASKED[LEDGER[pk].code])) ? pname : null);   // an unresolved primary this form once sent WITH a parent could sit under the advised row
      // the one-company advice names which record to open for each direction: the OWNED company carries the Parent (review round 14)
      var oneAdvice=function(row){ var nm=esc((row && (row.name||row.code)) || ''); return 'If another of your companies owns it, open it in Legal → Entities and set its Parent to that company. If it owns one of them, open that one instead and set its Parent to <b>'+nm+'</b>. Then set the Ownership %.'; };
      var boxRule=' The subsidiaries box only sets a parent on a company it creates while <b>'+pname+'</b> is saved or found; it does not change a company that is already stored.';
      // rows this click could not save: an HTTP error "didn't save"; no response means the form cannot know (the reply was lost, not the row)
      var notCountedNote=function(){
        var errs=httpRows.length, unsent=unsentRows.length, noResp=unknownRows.length, t=[];
        if(errs) t.push('The '+errs+' that didn&rsquo;t save '+plural(errs,'isn&rsquo;t','aren&rsquo;t')+' counted.');
        if(unsent) t.push('The '+unsent+' that '+plural(unsent,'wasn&rsquo;t','weren&rsquo;t')+' sent '+plural(unsent,'isn&rsquo;t','aren&rsquo;t')+' counted.');
        if(noResp) t.push('The '+noResp+' that may already be on the server (a send got no reply) '+plural(noResp,'isn&rsquo;t','aren&rsquo;t')+' counted — '+(nowAuthed ? 'check' : 'sign in, then check')+' Legal → Entities before retrying.');
        return ' <span class="su-dim">'+t.join(' ')+'</span>';
      };
      // a send of this form that got no reply, no read has settled, and this click did not send again (its line dropped from the list):
      // never left out of an ending unsaid — it may be in Legal → Entities. This click's own no-reply sends are said by notCountedNote (round 35)
      // a company this form stored under the same code (the line respelled; removed there since or not) means that send stored nothing:
      // FL keeps codes unique
      var heldByOwnRow=function(code){ return ORDER.some(function(k2){ var r=LEDGER[k2].row; return r && byCode([r], code).length; }); };
      var maybeOff=ORDER.filter(function(k){ var L=LEDGER[k]; return L.maybeStored && !L.row && L.state==='failed' && !seenKeys[k] && !heldByOwnRow(L.code); });
      var maybeNote=function(){ var M=maybeOff.length; return M ? ' <span class="su-dim">'+namesOf(maybeOff.map(function(k){ return LEDGER[k]; }))+' '+plural(M,'is','are')+' not counted — '+plural(M,'its send','their sends')+' got no reply, so '+plural(M,'it','they')+' may already be on the server: check Legal → Entities.</span>' : ''; };
      // settled no-reply sends, named once in every ending — the primary's own line where its sentence names it — and never counted:
      // "not counted" beside "You created N"; in the nothing-new ending they are left out of its count and only named (round 37)
      var settledKeys=ORDER.filter(function(k){ return isSettled(LEDGER[k]); });
      var settledNote=function(skipPrimary, beside){ var ks=settledKeys.filter(function(k){ return !(skipPrimary && primarySettled && isPrimaryLine(k)); }), M=ks.length;
        return M ? ' <span class="su-dim">'+namesOf(ks.map(function(k){ return LEDGER[k]; }))+' '+plural(M,'is','are')+' in Legal → Entities now — saved by '+plural(M,'the send','the sends')+' that got no reply, or added there since'+(beside ? ' — and '+plural(M,'is','are')+' not counted' : '')+': check '+plural(M,'its','their')+' Parent and Ownership % there.</span>' : ''; };
      var unconfirmedAny=!!(unknownRows.length || maybeOff.length || settledKeys.length || ORDER.some(function(k){ var L=LEDGER[k]; return L.noReply && !L.row && !heldByOwnRow(L.code); }));
      var ending=null;
      var removedN=ORDER.filter(function(k){ return LEDGER[k].row && LEDGER[k].removed; }).length;   // rows this form created that Legal → Entities no longer has
      var removedNote=function(){ return removedN ? ' <span class="su-dim">'+removedN+' this form created '+plural(removedN,'was','were')+' removed in Legal → Entities since and '+plural(removedN,'is','are')+' not counted.</span>' : ''; };
      if(n){
        ending='You created '+n+' compan'+plural(n,'y','ies')+'. ';
        var parts=[];
        if(primaryExisting) parts.push(primarySettled ? '<b>'+pname+'</b> is in Legal → Entities now — saved by the send that got no reply, or added there since — so it was not created again.'
                                                      : '<b>'+pname+'</b> already existed, so it was not created again.');
        if(subs && primaryFailed) parts.push('<b>'+pname+'</b> '+pReason()+'. The subsidiaries box needs it, so nothing was filed under it.'+pAdvice());
        if(pFact) parts.push(pFact);
        if(underCurrent.length){
          // the ownership % as Legal → Entities has it: not established (null) never consolidates; only 100.00 does
          var notEst=underCurrent.filter(function(r){ return r.ownership_pct==null; }), est=underCurrent.filter(function(r){ return r.ownership_pct!=null; });
          if(notEst.length){
            var K=notEst.length;
            parts.push(((others.length===1 || (K<others.length && K<=3)) ? namesOf(notEst)+' '+plural(K,'is','are') : K+' of them '+plural(K,'is','are'))+' filed under <b>'+pname+'</b> as its subsidiar'+plural(K,'y','ies')+' — '+plural(K,'its','their')+' Parent is set. '+plural(K,'Its','Their')+' ownership % is <b>not established</b>, so '+plural(K,'it does not consolidate','none of them consolidates')+' into '+pname+'&rsquo;s rollup yet — only 100.00 does. Set '+plural(K,'its','each one&rsquo;s')+' Ownership in Legal → Entities.');
          }
          if(est.length) parts.push(est.map(function(r){ var full=Number(r.ownership_pct)===100;
            return '<b>'+esc(r.name||r.code)+'</b> is filed under <b>'+pname+'</b> at '+esc(String(r.ownership_pct))+'% — '+(full ? 'it consolidates into '+pname+'&rsquo;s rollup' : 'it does not consolidate into '+pname+'&rsquo;s rollup; only 100.00 does'); }).join('. ')+'.');
        }
        if(underOther.length){
          // grouped by the parent's id (an unknown parent is one group); each parent is labelled once, against every row under it
          var byParent=Object.create(null), order=[]; underOther.forEach(function(r){ var p=rowById(r.parent_entity_id), key=p ? 'id:'+p.id : 'unknown'; if(!byParent[key]){ byParent[key]={ p:p, rows:[] }; order.push(key); } byParent[key].rows.push(r); });
          order.forEach(function(key){ var g=byParent[key], rows=g.rows, M=rows.length, nm=parentLabel(g.p, rows.map(function(r){ return r.name; }).concat([(primary && primary.name) || biz])); parts.push((M<=3 ? namesOf(rows) : M+' of them')+' '+plural(M,'is','are')+' filed under <b>'+esc(nm)+'</b>'+(rows.every(fromEarlier) ? ' from an earlier attempt' : '')+'.'); });
        }
        if(topLevel.length){
          var T=topLevel.length, allTop=(T===others.length) && !underCurrent.length && !underOther.length && !unverifiedN && !pFact;
          var subj=(T<=3 ? namesOf(topLevel) : ((underCurrent.length || underOther.length || (pFact && !primaryExisting)) ? 'The other '+T : T+' of them'))+' '+plural(T,'has','have');   // "other" only after a clause that named a COUNTED company
          var rule=(subs && primary) ? boxRule : '';   // the box is on and the primary is resolved: say what the box does, whatever the advice
          if(allTop && !(subs && target)){
            if(n===1 && others.length===1){
              parts.push(parts.length || primaryExisting
                ? subj+' no parent'+(target ? ' — if '+target+' owns it, open it in Legal → Entities and set its Parent to '+target+', then the Ownership %.' : '. '+oneAdvice(others[0]))
                : 'It has no parent. '+oneAdvice(others[0]));
            } else {
              parts.push('None of them are related to '+(primaryExisting ? pname+' or to each other' : 'each other')+' yet — if one owns another, open the one that is owned in Legal → Entities and set its Parent to its owner, then its Ownership % (only 100.00 consolidates into the parent&rsquo;s rollup).');
            }
            if(rule) parts[parts.length-1]+=rule;
          } else {
            parts.push(subj+' no parent yet — '+(target
              ? 'if '+target+' owns '+plural(T,'it','them')+', open '+plural(T,'it','each one')+' in Legal → Entities and set its Parent to '+target+'.'
              : 'if another company owns '+plural(T,'it','one')+', open it in Legal → Entities and set its Parent.')+
              rule);
          }
        }
        if(!parts.length && n===1) parts.push('It has no parent. '+oneAdvice(primary || { name:biz }));   // only the primary itself was stored
        ending+=parts.join(' ');
        if(other.length) ending+=notCountedNote();
        ending+=maybeNote();
        ending+=settledNote(true, true);
        if(refusedAll) ending+=' <span class="su-dim">'+refusedAll+' '+plural(refusedAll,'was','were')+' refused by the server and '+plural(refusedAll,'is','are')+' not counted.</span>';
        ending+=goneNote();
        // the box beside existing companies says what it did not do, as the nothing-new ending does (round 27)
        var exOthers=subs ? existsAll.filter(function(k){ return !isPrimaryLine(k); }).length : 0;
        if(existsAll.length) ending+=' <span class="su-dim">'+existsAll.length+' already existed and '+plural(existsAll.length,'is','are')+' not counted'+(exOthers ? ' — the subsidiaries box only sets a parent on a company it creates, so it did not change '+plural(existsAll.length,'it','them')+':' : ' —')+' check '+plural(existsAll.length,'its','their')+' Parent in Legal → Entities.</span>';
        ending+=removedNote();
        if(refreshFailed) ending+=' <span class="su-dim">Parents and ownership are shown as this form last saw them — Legal → Entities could not be read just now, so a change made there since is not shown.</span>';
        if(unverifiedN) ending+=' <span class="su-dim">'+unverifiedN+' could not be verified — the server did not echo a parent; check '+plural(unverifiedN,'its','their')+' Parent in Legal → Entities.</span>';
      } else if(existsAll.length || settledKeys.length || (pr && pr.state==='exists') || (pk && LEDGER[pk] && LEDGER[pk].state==='exists')){
        // no company stored by this form, but the names exist: still end honestly — no relationship was touched
        var pkExists=!!(pk && ((LEDGER[pk] && LEDGER[pk].state==='exists') || (pr && pr.state==='exists')));
        var ex=existsAll.length + ((pkExists && primaryMentioned && !primarySettled) ? 1 : 0);   // a settled line is named below, never counted here
        var exSubs=existsAll.filter(function(k){ return !isPrimaryLine(k); });                // existing names other than the primary
        ending='No new company was '+(unconfirmedAny ? 'confirmed' : 'created')+(!ex ? '.' : ' — '+ex+' compan'+plural(ex,'y','ies')+' already exist'+plural(ex,'s','')+'.'+
          ((subs && exSubs.length)
            // scoped to the companies that existed: a box send that got no reply may have filed one under the primary (round 38)
            ? ' The subsidiaries box only sets a parent on a company it creates, so it did not change '+(exSubs.length===1 ? '<b>'+esc(LEDGER[exSubs[0]].name)+'</b>: check its' : 'them: check each one&rsquo;s')+' Parent in Legal → Entities.'
            : ' Parent and Ownership % are set in Legal → Entities.'));
        if(other.length) ending+=notCountedNote();
        ending+=maybeNote();
        ending+=settledNote(false, false);
        if(refusedAll) ending+=' <span class="su-dim">'+refusedAll+' '+plural(refusedAll,'was','were')+' refused by the server and '+plural(refusedAll,'is','are')+' not counted.</span>';
        ending+=goneNote();
        ending+=removedNote();
      } else if(removedN){
        // every company this form created was removed in Legal → Entities since: the ending shown before described them — it is
        // replaced, never left standing as this form's status (round 24)
        // a send of this form that got no reply may have created a company it cannot see: say "confirmed", never "created" (round 34);
        // named once — by the not-counted note when this click sent it, else by maybeNote (round 35)
        ending='No company this form '+(unconfirmedAny ? 'confirmed' : 'created')+' is in Legal → Entities now — '+plural(removedN,'the one','all '+removedN)+' it created '+plural(removedN,'was','were')+' removed there since.';
        if(other.length) ending+=notCountedNote();
        ending+=maybeNote();
        if(refusedAll) ending+=' <span class="su-dim">'+refusedAll+' '+plural(refusedAll,'was','were')+' refused by the server and '+plural(refusedAll,'is','are')+' not counted.</span>';
        ending+=goneNote();
      } else if(endingEl && (goneKeys.length || other.length || refusedAll || maybeOff.length)){
        // an ending shown before described companies this click no longer has as it said (removed since, no longer typed): it is
        // replaced with what is true now, never left standing as this form's status (round 25)
        ending='No new company was '+(unconfirmedAny ? 'confirmed' : 'created')+'.';
        if(other.length) ending+=notCountedNote();
        ending+=maybeNote();
        if(refusedAll) ending+=' <span class="su-dim">'+refusedAll+' '+plural(refusedAll,'was','were')+' refused by the server and '+plural(refusedAll,'is','are')+' not counted.</span>';
        ending+=goneNote();
      }
      if(!ending && endingEl){ try{ endingEl.remove(); }catch(e){} endingEl=null; }   // nothing true left to say about companies: the old ending goes (round 25)
      if(ending){
        if(endingEl){ try{ endingEl.remove(); }catch(e){} endingEl=null; }
        endingEl=aBubble(ending+'<div class="setup-chiprow" style="margin-top:6px"><button type="button" class="echip su-open-entities">Open Legal → Entities</button></div>');
        var openBtn=endingEl && endingEl.querySelector('.su-open-entities');
        if(openBtn) openBtn.onclick=function(){
          var opened=false;
          if(typeof window.openLayer==='function'){ try{ openLayer('entities'); opened=!!document.getElementById('drill-iframe'); }catch(e){ opened=false; } }   // land on the tile that sets Parent + Ownership
          if(opened){
            try{ if(window.hideOverlay) hideOverlay('gov'); }catch(e){}                                       // leave the chat only once the tile is open
            var ov=document.getElementById('ov'); if(ov && ov.classList.contains('on')) document.body.style.overflow='hidden';   // hideOverlay released the page scroll lock the drill had set
            return;
          }
          aBubble('Open the <b>Entities</b> tile in the Legal area on your board.');            // the chat is still open, so this is seen
        };
      }
    };
    return true;
  }
  if (is('Hire or skip an employee') || /hire (or|and|\/) ?skip|hire an employee|hire\/skip/.test(t)){
    var hb=aBubble(''); paintHire(hb);
    return true;
  }
  if (is('Turn on an area') || /turn on (an|a) area|activate an area|turn an area on/.test(t)){
    if(!fl){ aBubble('Sign in to the Command Center to turn areas on.'); return true; }
    var areas=fl.areas().filter(function(a){ return a.id!=='brief' && a.id!=='overview'; });
    var html='Which area do you want to turn on? One click — data optional, fill it later.<div class="setup-chiprow">';
    areas.forEach(function(a){ html+='<button type="button" class="echip'+(a.active?' on':'')+'" data-area="'+esc(a.id)+'">'+(a.active?'✓ ':'')+escd(a.label)+'</button>'; });
    html+='</div>';
    var ab=aBubble(html);
    ab.querySelectorAll('[data-area]').forEach(function(btn){
      btn.onclick=function(){
        var g=btn.getAttribute('data-area');
        var offA=fl.offlineRefusal ? fl.offlineRefusal() : '';
        if(offA){ aBubble(esc(offA)); return; }   // refused before anything is sent
        var label=btn.textContent.replace('✓ ','');
        if(btn.textContent.indexOf('✓')===-1) btn.textContent='✓ '+btn.textContent;
        btn.classList.add('on');
        var emp=fl.areaEmployee(g);
        var said=aBubble('✅ <b>'+escd(label)+'</b> is live on your board'+(emp&&!emp.always?' — '+escd(emp.name)+' is available to hire for it':'')+'. Turn on another, or hire its employee?');
        Promise.resolve(fl.activateArea(g)).then(function(r){
          if(r && !r.ok && r.msg && said) said.insertAdjacentHTML('beforeend', '<div class="su-dim" style="margin-top:6px">'+esc(r.msg)+'</div>');
        });
      };
    });
    return true;
  }
  if (is('Yes — start setup') || is('Yes') || /^(yes|start setup|begin|let's go|lets go)/.test(t)){
    aBubble(entityStepOpen()
      ? 'Great — here’s how this works. Tell me your <b>business &amp; entities</b>, turn on the <b>areas</b> you use, and <b>hire or skip</b> each area’s employee. Everything files into your Document Navigator. Pick any to start — or just click an area on the board to set it up yourself.'
      : 'Great — here’s how this works. Turn on the <b>areas</b> you use, and <b>hire or skip</b> each area’s employee. Pick any to start — or just click an area on the board to set it up yourself.');
    setGchips(setupChipList(['Set up my business & entities','Turn on an area','Hire or skip an employee','I’ll set up manually','Finish setup']));
    return true;
  }
  return false;
}

// The "business & entities" step creates companies (POST /api/entities). It is offered only to someone who may create
// one here: a person who already holds companies, or the owner of an account that has none yet (the board's access
// fact, shared/fl-access.js via app.js). A person who was simply not given access is not offered a company to create —
// FL would accept one from any owner and file it beside the companies she cannot see. With no session reaching the
// API (the local demo) the walkthrough is unchanged: nothing it sends can land anywhere.
function entityStepOpen(){
  if (!(window.flApi && flApi.authed && flApi.authed())) return true;
  var S = window.TCC && window.TCC.STATE, a = S && S.access;
  return !!a && (a.kind === 'has' || a.kind === 'empty');
}
function entityStepClosed(fresh){
  var S = window.TCC && window.TCC.STATE, a = fresh !== undefined ? fresh : (S && S.access);
  var said = (typeof window.accessSentence === 'function') ? window.accessSentence(a) : '';
  return said || 'Adding companies isn’t open to your account here.';
}
function setupChipList(list){
  return entityStepOpen() ? list : list.filter(function(c){ return c !== 'Set up my business & entities'; });
}

// Setup-flavored entry (Phase 2 polish; Phase 3 wires the chips to the real engine above): opens the
// global TARS chat with a SETUP opener + setup actions that EXECUTE (not the generic advisor greeting).
function openSetup(){
  openGlobal();
  var msgs = $('gmsgs'), chips = $('gchips');
  if (msgs){
    msgs.insertAdjacentHTML('beforeend',
      '<div class="emsg a"><b>Let’s set up your Foundation Layer — ready to start?</b><br>'+
      (entityStepOpen() ? 'I’ll walk you through your business and entities, turn on the areas you want (or turn any on yourself in one click), '
                        : 'I’ll turn on the areas you want (or turn any on yourself in one click), ')+
      'hire or skip each area’s employee, and file everything into your Document Navigator as we go. '+
      'Text for now — voice conversation is coming soon.</div>');
    msgs.scrollTop = msgs.scrollHeight;
  }
  if (chips){
    chips.innerHTML = '';
    setupChipList(['Yes — start setup','Set up my business & entities','Turn on an area','Hire or skip an employee','I’ll set up manually','Finish setup'])
      .forEach(function(c){
        var b=document.createElement('button'); b.type='button'; b.className='echip'; b.textContent=c;
        b.onclick=function(){ var i=$('ginput'), s=$('gsend'); if(i&&s){ i.value=c; s.click(); } };
        chips.appendChild(b);
      });
  }
}

function $(id){ return document.getElementById(id); }

/* ── public API ── */
window.Agents = { autoDock: autoDock,
  init(state){
    STATE = state; TENANT = state.tenant;
    try { localStorage.removeItem('tcc_mem_queue'); } catch(e){}   // retired on-disk copy of the memory queue (now in-memory)
    // answer a drill-in that asks for its saved view config on load
    window.addEventListener('message', function(e){
      const d = e.data || {};
      if (e.origin !== window.location.origin) return;   // a tile of this site only — never a foreign frame
      if (d && d.type === 'tcc:viewcfg:request' && STATE.openLayer) pushViewConfig(STATE.openLayer);
    });
  },
  openGlobal: openGlobal,
  openSetup: openSetup,
  injectLayerEmployee: injectLayerEmployee,
  pushViewConfig: pushViewConfig,
  viewConfig: ViewConfig
};

})();
