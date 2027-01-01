/* ════════════════════════════════════════════════════════════════
   fl-tile-settings.js — SHARED tunable per-owner tile settings + employee-first setup
   Platform standard, extracted from the Rent Roll proof (Change 42) so every tile
   reuses ONE implementation instead of reinventing it.

   Drop-in. In any tile artifact:
     <script src="../../../shared/fl-tile-settings.js"></script>
     var settings = FLSettings.mount({
       tileId:  'rent-roll',            // key into data/STUB_TILE_SETTINGS.json tiles{}
       host:    '#setbar',              // element or selector to render the setbar into
       onChange: function(eff){ ... }   // called with effective params on load + every change
       // optional: dataUrl, owner, greet:false, title
     });
     settings.get()    -> effective params for the current owner   { key: value, ... }
     settings.owner()  -> current owner name
     settings.refresh()-> re-render the setbar

   • Self-contained: injects its own CSS + modal; fetches STUB_TILE_SETTINGS.json once (shared).
   • Per-owner: a manager may run properties for different owners, each with their own thresholds.
     Resolution order: per-owner localStorage answer -> file owner override -> tile default.
   • Employee-first: the tile's AI employee greets and asks; Manual form is the no-plug-in fallback.
   • SERVER-PERSISTED (Real-Data Foundation Part B): these knobs are REAL business rules
     (covenant ceilings, approval thresholds), so for a signed-in user they live in
     /api/tile-state under 'tile_settings::<tileId>' ({owners:{<owner>:{by,values,at}}}) and
     survive browsers/cache clears; localStorage stays as the offline/signed-out cache and is
     migrated up on first signed-in load (needs fl-auth.js + fl-api.js loaded first — degrades
     to localStorage-only when they're absent).
   • Quote-safe: addEventListener + data-attributes — NO inline onclick / JSON.stringify (TD-096).
   • THEME-ADAPTIVE (TD-097): every colour reads the page's own token first — the artifact.css
     names (--surf, --line, --mut ...), then the names bespoke pages use (--surface, --border,
     --text-dim ...), then a light or dark fallback picked from the page's own background. A page
     that does not load artifact.css (Deal Analyzer, Deal Decider) also gets the bar's buttons
     styled here, so the bar never renders unstyled. artifact.css tiles look as before.
   • OWNERS FROM THE ACCOUNT: signed in, the companies in the account (GET /api/entities, active
     ones) are offered in "These settings apply to", beside the default owner and any owner the
     settings file names. Signed out or refused, the list is what it was.
   • A tile the settings file does not list yet can pass its employee (opts.employee =
     {name, avatar, intro}) so the bar names who runs the tile instead of "your employee".
   ════════════════════════════════════════════════════════════════ */
(function(){
  if (window.FLSettings) return;                         // singleton guard

  var DEFAULT_URL = '../../../data/STUB_TILE_SETTINGS.json';
  var DEFAULT_OWNER = 'Your company (self-managed)';
  // Owner names earlier builds used as the default. Settings someone already saved under one of
  // them are read as the default owner's until that person saves or resets (then the new name is
  // written and the old copy dropped), so renaming the default never silently loses saved rules.
  var LEGACY_DEFAULT_OWNERS = ['ECH Management (self-managed)'];
  var cfgPromise = null;                                 // one shared fetch of the settings file
  var cssDone = false, modalEl = null, cardOwner = null;   // cardOwner: the mounted instance whose setup card is open

  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
  function money(n){ if(n==null||isNaN(n)) return '—'; return '$'+Number(n).toLocaleString('en-US'); }

  function loadCfg(url){
    if(!cfgPromise){
      cfgPromise = fetch(url||DEFAULT_URL,{cache:'no-store'})
        .then(function(r){ return r.ok?r.json():null; })
        .catch(function(){ return null; });
    }
    return cfgPromise;
  }

  /* ── theme detection (TD-097) ── */
  // A custom property's computed value on the root ('' when the page does not set it); null when computed styles
  // cannot be read at all.
  function cssVar(name){
    try{
      if(typeof getComputedStyle!=='function' || !document.documentElement) return null;
      return String(getComputedStyle(document.documentElement).getPropertyValue(name)||'').trim();
    }catch(e){ return null; }
  }
  // [r,g,b,a] from 'rgb(...)', 'rgba(...)', '#rgb' or '#rrggbb'; null when it cannot be read.
  function parseColor(c){
    c=String(c||'').trim().toLowerCase();
    var m=/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,\/]\s*([\d.]+%?))?\s*\)$/.exec(c);
    if(m){
      var a=m[4]===undefined?1:(/%$/.test(m[4])?parseFloat(m[4])/100:parseFloat(m[4]));
      return [+m[1],+m[2],+m[3],a];
    }
    m=/^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(c);
    if(m){
      var h=m[1]; if(h.length===3) h=h[0]+h[0]+h[1]+h[1]+h[2]+h[2];
      return [parseInt(h.slice(0,2),16),parseInt(h.slice(2,4),16),parseInt(h.slice(4,6),16),1];
    }
    return null;
  }
  // true = a dark colour, false = a light one, null = it says nothing (transparent or unreadable)
  function darkness(c){
    var p=parseColor(c); if(!p || p[3]===0) return null;
    return (0.2126*p[0]+0.7152*p[1]+0.0722*p[2]) < 128;
  }
  // Is the page dark? Its own --bg token, then the body's and the root's painted background, then the viewer's
  // light/dark preference; light when nothing says.
  function isDarkPage(){
    var d=darkness(cssVar('--bg'));
    try{
      if(d===null && typeof getComputedStyle==='function'){
        if(document.body) d=darkness(getComputedStyle(document.body).backgroundColor);
        if(d===null && document.documentElement) d=darkness(getComputedStyle(document.documentElement).backgroundColor);
      }
      if(d===null && typeof matchMedia==='function') d=!!matchMedia('(prefers-color-scheme: dark)').matches;
    }catch(e){}
    return d===true;
  }
  function schemeFallbacks(dark){
    return dark
      ? { surf:'#161616', surf2:'#1f1f1f', line:'#2a2a2e', mut:'#a1a1aa', fg:'#e8e8ea', bg:'#0d0f14', green:'#10b981', pbg:'#1c1830', pln:'#5b4b8a' }
      : { surf:'#ffffff', surf2:'#f1f5f9', line:'#d6dde6', mut:'#5b6577', fg:'#1a1a2e', bg:'#ffffff', green:'#10b981', pbg:'#efeafc', pln:'#a996e0' };
  }
  // Does the page carry the artifact.css tokens? Unknown (no computed styles) counts as yes: the old path.
  function hasSharedTokens(){ var v=cssVar('--surf'); return v===null || v!==''; }
  function ownClass(){ return hasSharedTokens() ? '' : ' fls-own'; }

  // The names the owner picker offers for the account's companies: active ones, by name (the code when a company
  // has no name), with the code added when two companies share a name. Plain text (escaped where rendered).
  function entityOwnerNames(list){
    var rows=(Array.isArray(list)?list:[]).filter(function(e){ return e && e.active!==false && (e.name||e.code); });
    var count={};
    rows.forEach(function(e){ var n=String(e.name||e.code).trim(); count[n]=(count[n]||0)+1; });
    var out=[];
    rows.forEach(function(e){
      var n=String(e.name||e.code).trim();
      if(count[n]>1 && e.code) n=n+' ('+String(e.code).trim()+')';
      if(n && out.indexOf(n)<0) out.push(n);
    });
    return out;
  }

  function injectCss(){
    if(cssDone) return; cssDone = true;
    var pal = schemeFallbacks(isDarkPage());
    // Each colour: the page's artifact.css token, then the bespoke pages' name for it, then the scheme fallback.
    var css =
      '.fls-bar,.fls-modal{'+
        '--fls-surf:var(--surf,var(--surface,'+pal.surf+'));'+
        '--fls-surf2:var(--surf2,var(--surface-2,'+pal.surf2+'));'+
        '--fls-line:var(--line,var(--border,'+pal.line+'));'+
        '--fls-mut:var(--mut,var(--text-dim,'+pal.mut+'));'+
        '--fls-fg:var(--fg,var(--text,'+pal.fg+'));'+
        '--fls-bg:var(--bg,'+pal.bg+');'+
        '--fls-green:var(--green,'+pal.green+');'+
        '--fls-pbg:var(--purplebg,'+pal.pbg+');'+
        '--fls-pln:var(--purpleln,'+pal.pln+');'+
        '--fls-r:var(--radius,12px);--fls-rs:var(--radius-sm,8px)}'+
      '.fls-bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:var(--fls-surf);color:var(--fls-fg);border:1px solid var(--fls-line);border-radius:var(--fls-rs);padding:9px 12px;margin-bottom:12px;font-size:13px}'+
      '.fls-si{font-weight:600}.fls-mut{color:var(--fls-mut)}'+
      '.fls-emp{display:inline-flex;align-items:center;gap:6px;font-weight:700}'+
      '.fls-av{width:22px;height:22px;border-radius:50%;background:var(--fls-pbg);border:1px solid var(--fls-pln);display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:800}'+
      '.fls-link{background:none;border:0;color:var(--fls-mut);font-weight:600;cursor:pointer;font-size:12px;margin-left:auto;text-decoration:underline}'+
      '.fls-modal{position:fixed;inset:0;background:rgba(0,0,0,.55);display:none;align-items:center;justify-content:center;padding:18px;z-index:60}'+
      '.fls-modal.on{display:flex}'+
      '.fls-card{background:var(--fls-bg);color:var(--fls-fg);border:1px solid var(--fls-line);border-radius:var(--fls-r);max-width:460px;width:100%;padding:18px;max-height:85vh;overflow:auto}'+
      '.fls-card h3{margin:0 0 4px;font-size:16px}'+
      '.fls-x{float:right;cursor:pointer;color:var(--fls-mut);font-size:20px;line-height:1;border:0;background:none}'+
      '.fls-q{margin-top:14px}.fls-q label{display:block;font-weight:600;font-size:14px;margin-bottom:6px}'+
      '.fls-in{width:100%;background:var(--fls-surf2);border:1px solid var(--fls-line);color:var(--fls-fg);border-radius:var(--fls-rs);padding:10px 12px;font-size:15px;box-sizing:border-box}'+
      '.fls-seg{display:inline-flex;border:1px solid var(--fls-line);border-radius:999px;overflow:hidden}'+
      '.fls-seg button{background:var(--fls-surf2);border:0;color:var(--fls-mut);padding:5px 11px;font-size:11px;font-weight:700;cursor:pointer}'+
      '.fls-seg button.on{background:var(--fls-green);color:var(--ongreen,#06150f)}'+
      '.fls-act{display:flex;align-items:center;gap:8px;width:100%;text-align:left;background:var(--fls-surf2);border:1px solid var(--fls-line);color:var(--fls-fg);border-radius:var(--fls-rs);padding:11px 13px;margin-top:8px;cursor:pointer;font-size:14px;font-weight:600}'+
      '.fls-act:hover{border-color:var(--fls-green)}.fls-act .ico{font-size:17px}'+
      '.fls-note{background:var(--fls-surf);border:1px solid var(--fls-line);border-radius:var(--fls-rs);padding:11px;margin-top:12px;font-size:12px;color:var(--fls-mut);line-height:1.5}'+
      // A page without artifact.css has no .btn / .small / .muted, so the bar styles its own. Scoped to .fls-own,
      // which is set only on such a page: the artifact.css tiles keep their own buttons.
      '.fls-own .btn{font:inherit;font-size:12px;font-weight:700;background:var(--fls-surf2);color:var(--fls-fg);border:1px solid var(--fls-line);border-radius:999px;padding:4px 12px;cursor:pointer}'+
      '.fls-own .btn:hover{border-color:var(--fls-green)}'+
      '.fls-own .btn.primary{background:var(--fls-green);border-color:var(--fls-green);color:var(--ongreen,#06150f)}'+
      '.fls-own .small{font-size:12px}.fls-own .muted{color:var(--fls-mut)}';
    var st = document.createElement('style'); st.id='fls-css'; st.textContent=css; document.head.appendChild(st);
  }

  /* W6-09: the setup card is a real dialog. Tile pages do not load the board's shared/fl-dialog.js, so this is a small
     in-file copy of the same contract: role=dialog, aria-modal and aria-labelledby (the card's heading, #fls-title);
     the opener's focus kept and given back; focus on the first control (after a repaint: the control just used);
     Tab wraps inside; every other child of <body> is inert while it is open, and only the nodes set here are lifted. */
  var dlg = { open:false, ret:null, covered:[], last:null, fallback:null };   // fallback: where focus goes when the opener was redrawn
  function dlgFocusables(root){
    var all=root.querySelectorAll('button, a, input, select, textarea, [tabindex]'), out=[];
    for(var i=0;i<all.length;i++){
      var n=all[i], ok=!n.disabled && !(n.tagName==='INPUT' && String(n.type).toLowerCase()==='hidden') &&
        !(n.tagName==='A' && !n.hasAttribute('href')) && n.getAttribute('tabindex')!=='-1';
      for(var p=n; ok && p && p!==root; p=p.parentNode){ if(p.nodeType!==1) break; if(p.hasAttribute('hidden') || (p.style && p.style.display==='none')) ok=false; }
      if(ok) out.push(n);
    }
    return out;
  }
  // The tester's "Report an issue" button and card (#fl-report-btn, #fl-report-modal, mounted by fl-auth.js when a tile
  // page is the top window) and anything marked data-fl-dialog-keep are never made inert, the same as fl-dialog.js:
  // Tab also reaches the button while it shows, and while the report card is open it owns Tab and Escape.
  function dlgKept(n){ return !!n && n.nodeType===1 && (n.id==='fl-report-btn' || n.id==='fl-report-modal' || n.hasAttribute('data-fl-dialog-keep')); }
  function dlgReportOpen(){ var m=document.getElementById('fl-report-modal'); return !!(m && m.classList && m.classList.contains('open')); }
  function dlgKeptShowing(){
    var out=[], kids=document.body.children;
    for(var i=0;i<kids.length;i++){ var n=kids[i];
      if(!dlgKept(n) || (n.id==='fl-report-modal' && !dlgReportOpen())) continue;
      if(n.hasAttribute('hidden') || n.hasAttribute('inert') || (n.style && n.style.display==='none')) continue;
      out.push(n); }
    return out;
  }
  function dlgTabList(){ var list=dlgFocusables(document.getElementById('fls-card')); if(!list.length) return list; dlgKeptShowing().forEach(function(k){ list=list.concat(k.id==='fl-report-btn' ? [k] : dlgFocusables(k)); }); return list; }
  function dlgInside(a){ if(!a) return false; if(modalEl.contains(a)) return true; var ks=dlgKeptShowing(); for(var i=0;i<ks.length;i++) if(ks[i]===a || ks[i].contains(a)) return true; return false; }
  function dlgOpen(){
    var card=document.getElementById('fls-card');
    modalEl.setAttribute('role','dialog'); modalEl.setAttribute('aria-modal','true'); modalEl.setAttribute('aria-labelledby','fls-title');
    var again=dlg.open;
    if(!again){
      dlg.open=true; dlg.ret=document.activeElement; dlg.covered=[];
      var kids=document.body.children;
      for(var i=0;i<kids.length;i++){ var n=kids[i]; if(n===modalEl || n.tagName==='SCRIPT' || n.hasAttribute('inert') || dlgKept(n)) continue; n.setAttribute('inert',''); dlg.covered.push(n); }
    }
    var t=null;
    if(again && dlg.last){ card.querySelectorAll('[data-fls]').forEach(function(el){ if(!t && el.getAttribute('data-fls')===dlg.last) t=el; }); }
    if(!t) t=dlgFocusables(card)[0] || null;
    if(t && t.focus){ try{ t.focus(); }catch(e){} }
  }
  function dlgClose(){
    if(!dlg.open) return;
    dlg.open=false; dlg.last=null;
    dlg.covered.forEach(function(n){ n.removeAttribute('inert'); }); dlg.covered=[];
    var r=dlg.ret; dlg.ret=null;
    if(!(r && r.focus && document.contains(r)) && dlg.fallback){ try{ r=dlg.fallback(); }catch(e){ r=null; } }
    if(r && r.focus && document.contains(r)){ try{ r.focus(); }catch(e){} }
  }
  function ensureModal(){
    if(modalEl) return modalEl;
    injectCss();
    modalEl = document.createElement('div');
    modalEl.className = 'fls-modal'+ownClass();
    modalEl.innerHTML = '<div class="fls-card" id="fls-card"></div>';
    document.body.appendChild(modalEl);
    modalEl.addEventListener('click', function(e){ if(e.target===modalEl) closeModal(); });
    // the control just used, so a repaint (mode switch, owner change) gives focus back to it
    var remember=function(e){ var b=e.target && e.target.closest ? e.target.closest('[data-fls]') : null; if(b) dlg.last=b.getAttribute('data-fls'); };
    modalEl.addEventListener('click', remember, true); modalEl.addEventListener('change', remember, true);   // capture: before the control's own handler repaints
    // V2-1: fl-auth.js's own Escape listener (added at page load, so it runs before this one) has already shut the
    // report card by the time the listener below runs. Whether the card was open is therefore read on the way
    // down (capture phase, before any bubble listener), so one Escape closes only the dialog on top.
    var reportAtKey=false;
    document.addEventListener('keydown', function(){ reportAtKey=dlgReportOpen(); }, true);
    document.addEventListener('keydown', function(e){
      if(dlg.open && (reportAtKey || dlgReportOpen())) return;   // the report card is open over the setup card: it owns both keys
      if(e.key==='Escape'){ closeModal(); return; }
      if(e.key!=='Tab' || !dlg.open) return;
      var list=dlgTabList(); if(!list.length) return;
      var a=document.activeElement, first=list[0], last=list[list.length-1], inside=dlgInside(a);
      var at=inside ? list.indexOf(a) : -1;   // with a kept control showing, step through the joined list (it is not in DOM order)
      if(at>=0 && dlgKeptShowing().length){ e.preventDefault(); list[(at+(e.shiftKey ? list.length-1 : 1))%list.length].focus(); return; }
      if(e.shiftKey){ if(!inside || a===first){ e.preventDefault(); last.focus(); } }
      else if(!inside || a===last){ e.preventDefault(); first.focus(); }
    });
    return modalEl;
  }
  // (the dialog part never stands in the way of the card: a page without a full DOM still gets the card as before)
  function setCard(html){ ensureModal();
    try{ var fa=document.activeElement; if(dlg.open && fa && modalEl.contains(fa) && fa.getAttribute('data-fls')) dlg.last=fa.getAttribute('data-fls'); }catch(e){}
    document.getElementById('fls-card').innerHTML = html; modalEl.classList.add('on'); try{ dlgOpen(); }catch(e){} }
  function closeModal(){ if(modalEl) modalEl.classList.remove('on'); cardOwner = null; try{ dlgClose(); }catch(e){} }

  /* ── one mounted instance per tile ── */
  function mount(opts){
    opts = opts || {};
    var tileId  = opts.tileId;
    var hostEl  = typeof opts.host==='string' ? document.querySelector(opts.host) : opts.host;
    if(!hostEl){                                   // no host given: auto-place the bar just under the tile heading
      hostEl=document.createElement('div');
      var _h=document.querySelector('.art-head');
      if(_h && _h.parentNode){ _h.parentNode.insertBefore(hostEl, _h.nextSibling); }
      else { var _w=document.querySelector('.art-wrap')||document.body; _w.insertBefore(hostEl, _w.firstChild); }
    }
    var onChange= opts.onChange || function(){};
    var SETCFG=null, OWNER=null, BASE_OWNER=null, START_OWNER=null, EMP=true, MODE='guided';
    var SRV=null;                                  // server copy: {owners:{<owner>:{by,values,at}}}

    function srvKey(){ return 'tile_settings::'+tileId; }
    function srvAuthed(){ return !!(window.flApi && flApi.authed && flApi.authed() && window.flTileState); }
    function syncFromServer(){
      // Server copy is authoritative for a signed-in user. Write-through into localStorage so the
      // savedFor()/effective() reads keep working (LS = offline cache).
      if(!srvAuthed()) return;
      flTileState.get(srvKey()).then(function(r){
        if(r && r.ok && r.data && r.data.state && r.data.state.owners){
          SRV = r.data.state;
          Object.keys(SRV.owners).forEach(function(o){
            lsWrite(o, SRV.owners[o]);
          });
          // A copy under an earlier default owner name that the server no longer holds is stale
          // (another device saved or reset and dropped it). Remove it here too, so nothing that
          // scans these keys (Watchlist, the brief router) reads the old value first.
          LEGACY_DEFAULT_OWNERS.forEach(function(o){
            if(!Object.prototype.hasOwnProperty.call(SRV.owners, o)) lsDrop(o);
          });
          renderSetbar(); onChange(effective(OWNER));
        } else if(r && r.status === 404){
          // No server row yet -> start EMPTY. We do NOT migrate stale localStorage thresholds up:
          // that would repopulate a cleared/brand-new tenant with another context's covenant knobs.
          // Only an explicit save() writes this tenant's server settings (Real-Data honest baseline).
          SRV = { owners: {} };
        }
      });
    }
    function pushToServer(){
      if(!srvAuthed()) return;
      if(!SRV) SRV = { owners: {} };
      var s = savedFor(OWNER);
      if(s) SRV.owners[OWNER] = s; else delete SRV.owners[OWNER];
      if(OWNER===BASE_OWNER) LEGACY_DEFAULT_OWNERS.forEach(function(o){ delete SRV.owners[o]; });
      flTileState.put(srvKey(), SRV);
    }

    var ENT_OWNERS=[];                             // the account's companies (GET /api/entities), names only
    var TILE_LEAD={ 'portfolio-facts':'Margo', 'business-plan':'Quinn', 'employees':'Quinn', 'feedback':'Quinn', 'resources':'Quinn', 'system-requirements':'Quinn' };
    function tileCfg(){ return (SETCFG && SETCFG.tiles && SETCFG.tiles[tileId]) || {params:[]}; }
    function params(){ return tileCfg().params || []; }
    function emp(){
      var e=tileCfg().employee || opts.employee;     // the settings file first; a tile it does not list yet may pass one
      if(e && e.name) return e;
      var n=TILE_LEAD[tileId] || 'TARS';                // same lead as the tile's Ask button (config/layers.json)
      return {name:n, avatar:n.charAt(0), intro:''};
    }
    function title(){ return opts.title || tileCfg().title || tileId; }
    function lsKey(owner){ return 'tcc_tile_settings::'+tileId+'::'+owner; }
    // TD-264: the knobs are this person's — FLState keys them by account ('<lsKey>::<account>') and clears them at
    // sign-out; the plain reads/writes are the no-FLState fallback only. Scanners (Watchlist, the brief router)
    // match the same suffix.
    function lsWrite(owner, v){ try{ if(window.FLState&&FLState.setLocal) FLState.setLocal(lsKey(owner), v); else localStorage.setItem(lsKey(owner), JSON.stringify(v)); }catch(e){} }
    function lsDrop(owner){ try{ if(window.FLState&&FLState.removeLocal) FLState.removeLocal(lsKey(owner)); else localStorage.removeItem(lsKey(owner)); }catch(e){} }
    function readSaved(owner){ try{ return (window.FLState&&FLState.local) ? FLState.local(lsKey(owner)) : JSON.parse(localStorage.getItem(lsKey(owner))||'null'); }catch(e){ return null; } }
    function savedFor(owner){
      var v=readSaved(owner);
      if(!v && owner===BASE_OWNER){
        for(var i=0;i<LEGACY_DEFAULT_OWNERS.length && !v;i++){ v=readSaved(LEGACY_DEFAULT_OWNERS[i]); }
      }
      return v;
    }
    function dropLegacy(owner){ if(owner===BASE_OWNER) LEGACY_DEFAULT_OWNERS.forEach(function(o){ lsDrop(o); }); }
    function configured(owner){ return !!savedFor(owner); }
    function effective(owner){
      var out={}; params().forEach(function(p){ out[p.key]=p.default; });
      var fileOv=(tileCfg().owners||{})[owner]; if(fileOv){ for(var k in fileOv) out[k]=fileOv[k]; }
      var ls=savedFor(owner); if(ls&&ls.values){ for(var k2 in ls.values) out[k2]=ls.values[k2]; }
      return out;
    }
    // Who settings can apply to: the one picked now, the starting owner, the account's companies, and any owner the
    // settings file names. Each name once.
    function ownersList(){
      var l=[];
      function add(k){ if(k && l.indexOf(k)<0) l.push(k); }
      add(OWNER); add(START_OWNER);
      ENT_OWNERS.forEach(add);
      Object.keys(tileCfg().owners||{}).forEach(add);
      return l;
    }
    // Signed in: the account's active companies join the owner list. A refusal or no answer leaves it as it was.
    function loadEntityOwners(){
      if(!(window.flApi && flApi.authed && flApi.authed() && window.flEntities && typeof flEntities.listX==='function')) return;
      var p; try{ p=flEntities.listX(); }catch(e){ return; }
      Promise.resolve(p).then(function(r){
        if(!(r && r.ok && Array.isArray(r.data))) return;
        ENT_OWNERS=entityOwnerNames(r.data);
        // an open setup card gets the new names in its owner picker only: rebuilding the whole card would throw
        // away numbers typed but not saved yet
        if(modalEl && cardOwner===ctrl){
          var card=document.getElementById('fls-card'), sel=card && card.querySelector('select[data-fls="owner"]');
          if(sel) sel.innerHTML=ownerOptions();
        }
      }, function(){});
    }

    function renderSetbar(){
      if(!hostEl) return;
      injectCss();                                 // ensure styles exist even before any modal opens
      hostEl.className='fls-bar'+ownClass();
      var e=emp(), hasParams=params().length>0;
      if(hasParams && configured(OWNER)){
        var saved=savedFor(OWNER), by=saved.by||(EMP?'guided':'manual'), eff=effective(OWNER);
        // 'guided' = the tile's employee set it (name resolved from the config here, not stored);
        // older saves carried the name itself — still shown, escaped.
        var byTxt=(by==='manual')?'manually':('by '+esc(by==='guided'?e.name:by));
        var summary=params().map(function(p){ return esc(p.label.split('(')[0].trim())+': '+(p.type==='money'?money(eff[p.key]):(esc(eff[p.key])+(p.unit?(' '+p.unit):''))); }).slice(0,3).join(' · ');
        hostEl.innerHTML='<span class="fls-si">⚙️ Tuned '+byTxt+' for '+esc(OWNER)+'</span>'+
          '<span class="fls-mut">'+summary+'</span>'+
          '<button class="btn sm" data-fls="adjust">Adjust</button>';
      } else if(EMP){
        hostEl.innerHTML='<span class="fls-emp"><span class="fls-av">'+esc(e.avatar)+'</span> '+esc(e.name)+(hasParams?' can set this tile up for you':' is set up and ready')+'</span>'+
          '<button class="btn sm primary" data-fls="guided">'+(hasParams?('Set up with '+esc(e.name)):('Meet '+esc(e.name)))+'</button>'+
          (hasParams?'<button class="btn sm" data-fls="manual">Manual setup</button>':'');
      } else {
        hostEl.innerHTML='<span class="fls-si">⚙️ '+(hasParams?'This tile isn’t set up':'No setup needed')+'</span>'+
          '<span class="fls-mut">'+(hasParams?'AI employee is a paid add-on — set the parameters manually':'Nothing to tune on this tile yet')+'</span>'+
          (hasParams?'<button class="btn sm primary" data-fls="manual">Manual settings</button>':'');
      }
      hostEl.querySelectorAll('[data-fls]').forEach(function(b){
        b.addEventListener('click', function(){
          var a=b.getAttribute('data-fls');
          if(a==='adjust') openSetup();
          else if(a==='guided') openSetup('guided');
          else if(a==='manual') openSetup('manual');
        });
      });
    }

    function ownerOptions(){
      return ownersList().map(function(o){return '<option'+(o===OWNER?' selected':'')+'>'+esc(o)+'</option>';}).join('');
    }
    function setupBody(){
      var e=emp(), guided=(MODE==='guided'&&EMP), eff=effective(OWNER), hasParams=params().length>0;
      var head='<button class="fls-x" data-fls="close" aria-label="Close">×</button>';
      if(guided){ head+='<h3 id="fls-title"><span class="fls-emp"><span class="fls-av" aria-hidden="true">'+esc(e.avatar)+'</span> '+(hasParams?('Set up with '+esc(e.name)):('Meet '+esc(e.name)))+'</span></h3><div class="small muted" style="margin-bottom:8px">'+esc(e.intro||'')+'</div>'; }
      else { head+='<h3 id="fls-title"><span aria-hidden="true">⚙️</span> Manual settings — '+esc(title())+'</h3><div class="small muted" style="margin-bottom:8px">Set each parameter for this owner. '+(EMP?'':'(The guided setup needs the AI employee add-on.)')+'</div>'; }
      // owner picker — who these settings apply to
      var osel='<div class="fls-q"><label for="fls-owner">These settings apply to</label><select class="fls-in" id="fls-owner" data-fls="owner">'+ownerOptions()+'</select><div class="small muted" style="margin-top:4px">Each owner can have different rules — this is '+esc(OWNER)+'.</div></div>';
      // mode toggle (only when the employee is available)
      var toggle = EMP ? '<div style="margin-top:10px"><span class="fls-seg"><button class="'+(guided?'on':'')+'" data-fls="mode-guided">Ask '+esc(e.name)+'</button><button class="'+(!guided?'on':'')+'" data-fls="mode-manual">Manual</button></span></div>' : '';
      if(!hasParams){
        return head+toggle+'<div class="fls-note">Nothing to tune on this tile yet — '+esc(e.name)+' is ready. As this tile gains options, they’ll show up here for '+esc(OWNER)+'.</div>'+
          '<button class="fls-act" data-fls="close"><span class="ico" aria-hidden="true">👍</span> Got it</button>';
      }
      var fields=params().map(function(p){
        var prompt=guided?esc(p.q||p.label):esc(p.label);
        var unit=p.unit?(' <span class="muted">('+esc(p.unit)+')</span>'):(p.type==='money'?' <span class="muted">($)</span>':'');
        return '<div class="fls-q"><label for="fls_set_'+esc(p.key)+'">'+prompt+unit+'</label><input class="fls-in" id="fls_set_'+esc(p.key)+'" type="number" value="'+esc(eff[p.key])+'"'+(p.min!=null?' min="'+p.min+'"':'')+(p.max!=null?' max="'+p.max+'"':'')+'></div>';
      }).join('');
      var note=guided
        ? '<div class="fls-note">'+esc(e.name)+' writes your answers to this tile’s settings for '+esc(OWNER)+'. Change them anytime. '+(srvAuthed()?'(Saved to your account — follows you across browsers.)':'(Saved on this device; sign in to save to your account.)')+'</div>'
        : '<div class="fls-note">Manual settings save to this tile for '+esc(OWNER)+'. '+(EMP?'Prefer questions? Switch to “Ask '+esc(e.name)+'.”':'The AI employee add-on can do this for you with a few questions.')+'</div>';
      var actions='<button class="fls-act" data-fls="save"><span class="ico" aria-hidden="true">✅</span> Save settings</button>'+
        '<button class="fls-act" data-fls="defaults"><span class="ico" aria-hidden="true">↩️</span> Use the defaults</button>';
      return head+toggle+osel+fields+actions+note;
    }

    // (Save and defaults redraw the bar before the card closes, so focus goes back to the bar's own button, found again)
    function showSetup(){ dlg.fallback=function(){ return hostEl ? hostEl.querySelector('[data-fls]') : null; }; setCard(setupBody()); cardOwner=ctrl; wireSetup(); }
    function openSetup(mode){ if(mode) MODE=mode; if(!EMP) MODE='manual'; showSetup(); }
    function wireSetup(){
      var card=document.getElementById('fls-card'); if(!card) return;
      card.querySelectorAll('[data-fls]').forEach(function(el){
        var a=el.getAttribute('data-fls');
        if(a==='owner'){ el.addEventListener('change', function(){ OWNER=el.value; renderSetbar(); onChange(effective(OWNER)); showSetup(); }); return; }
        el.addEventListener('click', function(){
          if(a==='close') closeModal();
          else if(a==='mode-guided'){ MODE='guided'; showSetup(); }
          else if(a==='mode-manual'){ MODE='manual'; showSetup(); }
          else if(a==='save') saveSetup();
          else if(a==='defaults') useDefaults();
        });
      });
    }
    function saveSetup(){
      var vals={}; params().forEach(function(p){ var el=document.getElementById('fls_set_'+p.key); if(el){ var n=Number(el.value); vals[p.key]=isNaN(n)?p.default:n; } });
      // by: 'guided' | 'manual' — a mode marker; the employee's name is config, resolved when rendered (CodeQL #12)
      lsWrite(OWNER, {by:(MODE==='guided'&&EMP)?'guided':'manual', values:vals, at:new Date().toISOString()});
      dropLegacy(OWNER);
      pushToServer();
      renderSetbar(); closeModal(); onChange(effective(OWNER));
    }
    function useDefaults(){ lsDrop(OWNER); dropLegacy(OWNER); pushToServer(); renderSetbar(); closeModal(); onChange(effective(OWNER)); }

    var ctrl = {
      get:     function(){ return effective(OWNER); },
      owner:   function(){ return OWNER; },
      refresh: function(){ renderSetbar(); },
      openSetup: function(mode){ openSetup(mode); }
    };
    loadCfg(opts.dataUrl).then(function(cfg){
      SETCFG = cfg || {};
      OWNER  = opts.owner || SETCFG.default_owner || DEFAULT_OWNER;
      BASE_OWNER = opts.owner ? null : OWNER;            // legacy-name reads apply to the default owner only
      START_OWNER = OWNER;
      if(SETCFG.employee_plugin_enabled===false) EMP=false;
      MODE = EMP ? 'guided' : 'manual';
      renderSetbar();
      onChange(effective(OWNER));                                   // initial effective params
      syncFromServer();                                             // authoritative copy (Part B)
      loadEntityOwners();                                           // the account's companies as owners
      if(opts.greet!==false && params().length && !configured(OWNER)) openSetup();  // employee greets first
      if(opts.onReady) opts.onReady(ctrl);
    });
    return ctrl;
  }

  window.FLSettings = { mount: mount,
    util: { parseColor: parseColor, darkness: darkness, schemeFallbacks: schemeFallbacks, entityOwnerNames: entityOwnerNames } };
})();
