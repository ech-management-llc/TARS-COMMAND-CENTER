/* ════════════════════════════════════════════════════════════════
   fl-scope-select.js — SHARED multi-entity / multi-property scope selector
   Platform standard, generalized from the Financial entity scope (Change 39) and the
   Rent Roll property scope (Change 43) so every multi-axis tile reuses ONE implementation.

   Drop-in. In any tile artifact:
     <script src="../../../shared/fl-scope-select.js"></script>
     var scope = FLScope.create({
       items:      [{id, label, sub?, ...}],   // the things being scoped
       unit:       'entity',                    // or 'property' — noun for labels
       unitPlural: 'entities',                  // optional (defaults unit+'s')
       label:      'Financials for',            // bar prefix
       persistKey: 'tcc_fin_entity_sel',        // localStorage key
       quickPicks: [{label, ids:[...]}],        // optional (e.g. by owner/entity)
       groups:     [{label, match:fn(item)}],   // optional checklist grouping (e.g. SF/MF)
       host:       '#scopebar',                 // OPTIONAL — render the default bar+modal here.
                                                //   Omit it to drive your own UI via the API below.
       onChange:   function(ids, isAll){ ... }  // called on load + every change
     });
     scope.selected()  -> array of selected ids (all ids when "all")
     scope.isAll()     -> bool        scope.has(id) -> bool
     scope.toggle(id)  scope.set(ids)  scope.selectAll()  scope.openChooser()  scope.refresh()

   • State + persistence + onChange are always available; the default bar/modal is opt-in (host).
     Financial keeps its rows-as-toggles UX by using the API without a host; Rent Roll + new
     tiles use the default bar+modal for free.
   • "all" persists by clearing the key; a subset persists the id list; stale ids pruned on load.
   • Quote-safe: addEventListener + data-attributes — NO inline onclick / JSON.stringify (TD-096).
   ════════════════════════════════════════════════════════════════ */
(function(){
  if (window.FLScope) return;                            // singleton guard
  var cssDone=false, modalEl=null;

  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }

  function injectCss(){
    if(cssDone) return; cssDone=true;
    var css=
      '.flsc-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;background:var(--surf);border:1px solid var(--line);border-radius:var(--radius-sm);padding:9px 12px;margin-bottom:12px;font-size:13px}'+
      '.flsc-si{font-weight:600}'+
      '.flsc-modal{position:fixed;inset:0;background:rgba(0,0,0,.55);display:none;align-items:center;justify-content:center;padding:18px;z-index:60}'+
      '.flsc-modal.on{display:flex}'+
      '.flsc-card{background:var(--bg,#0d0f14);border:1px solid var(--line);border-radius:var(--radius);max-width:460px;width:100%;padding:18px;max-height:85vh;overflow:auto}'+
      '.flsc-card h3{margin:0 0 4px;font-size:16px}'+
      '.flsc-x{float:right;cursor:pointer;color:var(--mut);font-size:20px;line-height:1;border:0;background:none}'+
      '.flsc-qp{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px}'+
      '.flsc-sub{font-size:11px;font-weight:700;letter-spacing:.5px;color:var(--mut);margin:12px 0 6px}'+
      '.flsc-pick{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 12px;border:1px solid var(--line);border-radius:var(--radius-sm);margin-bottom:6px;cursor:pointer}'+
      '.flsc-pick:hover{background:var(--surf2)}.flsc-pick.on{background:var(--greenbg);border-color:var(--greenln)}'+
      '.flsc-ck{display:inline-block;width:16px;color:var(--green);font-weight:800}'+
      '.flsc-act{display:flex;align-items:center;gap:8px;width:100%;text-align:left;background:var(--surf2);border:1px solid var(--line);color:var(--fg,#e8e8ea);border-radius:var(--radius-sm);padding:11px 13px;margin-top:8px;cursor:pointer;font-size:14px;font-weight:600}'+
      '.flsc-act:hover{border-color:var(--green)}.flsc-act .ico{font-size:17px}';
    var st=document.createElement('style'); st.id='flsc-css'; st.textContent=css; document.head.appendChild(st);
  }
  /* W6-09: the chooser is a real dialog. Tile pages do not load the board's shared/fl-dialog.js, so this is a small
     in-file copy of the same contract: role=dialog, aria-modal and aria-labelledby (#flsc-title); the opener's focus
     kept and given back; focus on the first control (after a repaint: the control just used, a row found again by its
     id); Tab wraps inside; Escape closes; every other child of <body> is inert while it is open, and only the nodes set
     here are lifted. Each row is a checkbox a keyboard can reach (Tab) and toggle (Enter or Space). */
  var dlg={ open:false, ret:null, covered:[], last:null, fallback:null };   // fallback: where focus goes when the opener was redrawn
  function dlgFocusables(root){
    var all=root.querySelectorAll('button, a, input, select, textarea, [tabindex]'), out=[];
    for(var i=0;i<all.length;i++){
      var n=all[i], ok=!n.disabled && !(n.tagName==='A' && !n.hasAttribute('href')) && n.getAttribute('tabindex')!=='-1';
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
  function dlgTabList(){ var list=dlgFocusables(document.getElementById('flsc-card')); if(!list.length) return list; dlgKeptShowing().forEach(function(k){ list=list.concat(k.id==='fl-report-btn' ? [k] : dlgFocusables(k)); }); return list; }
  function dlgInside(a){ if(!a) return false; if(modalEl.contains(a)) return true; var ks=dlgKeptShowing(); for(var i=0;i<ks.length;i++) if(ks[i]===a || ks[i].contains(a)) return true; return false; }
  function dlgOpen(){
    var card=document.getElementById('flsc-card');
    modalEl.setAttribute('role','dialog'); modalEl.setAttribute('aria-modal','true'); modalEl.setAttribute('aria-labelledby','flsc-title');
    var again=dlg.open;
    if(!again){
      dlg.open=true; dlg.ret=document.activeElement; dlg.covered=[];
      var kids=document.body.children;
      for(var i=0;i<kids.length;i++){ var n=kids[i]; if(n===modalEl || n.tagName==='SCRIPT' || n.hasAttribute('inert') || dlgKept(n)) continue; n.setAttribute('inert',''); dlg.covered.push(n); }
    }
    var t=null, L=dlg.last;
    if(again && L){ card.querySelectorAll('[data-flsc]').forEach(function(el){ if(!t && el.getAttribute('data-flsc')===L.a && (L.id===null || el.getAttribute('data-id')===L.id) && (L.qpi===null || el.getAttribute('data-qpi')===L.qpi)) t=el; }); }
    if(!t) t=dlgFocusables(card)[0] || null;
    if(t && t.focus){ try{ t.focus(); }catch(e){} }
  }
  function dlgKey(b){ return { a:b.getAttribute('data-flsc'), id:b.getAttribute('data-id'), qpi:b.getAttribute('data-qpi') }; }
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
    modalEl=document.createElement('div'); modalEl.className='flsc-modal';
    modalEl.innerHTML='<div class="flsc-card" id="flsc-card"></div>';
    document.body.appendChild(modalEl);
    modalEl.addEventListener('click', function(e){ if(e.target===modalEl) closeModal(); });
    modalEl.addEventListener('click', function(e){
      var b=e.target && e.target.closest ? e.target.closest('[data-flsc]') : null;
      if(b) dlg.last=dlgKey(b);
    }, true);   // capture: before the row's own handler repaints
    // V2-1: fl-auth.js's own Escape listener (added at page load, so it runs before this one) has already shut the
    // report card by the time the listener below runs. Whether the card was open is therefore read on the way
    // down (capture phase, before any bubble listener), so one Escape closes only the dialog on top.
    var reportAtKey=false;
    document.addEventListener('keydown', function(){ reportAtKey=dlgReportOpen(); }, true);
    document.addEventListener('keydown', function(e){
      if(dlg.open && (reportAtKey || dlgReportOpen())) return;   // the report card is open over the chooser: it owns both keys
      if(e.key==='Escape'){ closeModal(); return; }
      if(!dlg.open) return;
      var a=document.activeElement;
      if((e.key==='Enter' || e.key===' ' || e.key==='Spacebar') && a && a.getAttribute && a.getAttribute('data-flsc')==='pick' && modalEl.contains(a)){
        e.preventDefault(); a.click(); return;
      }
      if(e.key!=='Tab') return;
      var list=dlgTabList(); if(!list.length) return;
      var first=list[0], last=list[list.length-1], inside=dlgInside(a);
      var at=inside ? list.indexOf(a) : -1;   // with a kept control showing, step through the joined list (it is not in DOM order)
      if(at>=0 && dlgKeptShowing().length){ e.preventDefault(); list[(at+(e.shiftKey ? list.length-1 : 1))%list.length].focus(); return; }
      if(e.shiftKey){ if(!inside || a===first){ e.preventDefault(); last.focus(); } }
      else if(!inside || a===last){ e.preventDefault(); first.focus(); }
    });
    return modalEl;
  }
  // (the dialog part never stands in the way of the chooser: a page without a full DOM still gets it as before)
  function setCard(html){ ensureModal();
    try{ var fa=document.activeElement; if(dlg.open && fa && modalEl.contains(fa) && fa.getAttribute('data-flsc')) dlg.last=dlgKey(fa); }catch(e){}
    document.getElementById('flsc-card').innerHTML=html; modalEl.classList.add('on'); try{ dlgOpen(); }catch(e){} }
  function closeModal(){ if(modalEl) modalEl.classList.remove('on'); try{ dlgClose(); }catch(e){} }

  function create(opts){
    opts=opts||{};
    var items=opts.items||[];
    var unitPlural=opts.unitPlural||((opts.unit||'item')+'s');
    var key=opts.persistKey;
    var quickPicks=opts.quickPicks||[];
    var groups=opts.groups||null;
    var hostEl=typeof opts.host==='string'?document.querySelector(opts.host):opts.host;
    var onChange=opts.onChange||function(){};
    var idOf=opts.idOf||function(it){ return it.id; };
    var labelOf=opts.labelOf||function(it){ return it.label||it.id; };
    var SEL=null;                                        // null = all

    function allIds(){ return items.map(idOf); }
    function isAll(){ return !SEL || SEL.length>=items.length; }
    function has(id){ return !SEL || SEL.indexOf(id)>=0; }
    function selected(){ return isAll()?allIds():SEL.slice(); }
    function count(){ return isAll()?items.length:SEL.length; }
    function load(){
      try{ var s=(window.FLState&&FLState.local) ? FLState.local(key) : JSON.parse(localStorage.getItem(key)||'null');   // this person's selection (TD-264)
        if(Array.isArray(s)&&s.length){ var valid=allIds(); SEL=s.filter(function(i){ return valid.indexOf(i)>=0; }); if(!SEL.length) SEL=null; }
      }catch(e){}
    }
    function save(){
      try{
        var S=window.FLState, keep=(SEL&&SEL.length&&SEL.length<items.length);
        if(S&&S.setLocal){ if(keep) S.setLocal(key, SEL); else S.removeLocal(key); }        // this person's selection (TD-264)
        else { if(keep) localStorage.setItem(key, JSON.stringify(SEL)); else localStorage.removeItem(key); }
      }catch(e){}
    }
    function fire(){ save(); renderBar(); refreshChooser(); onChange(selected(), isAll()); }
    function setAll(){ SEL=null; fire(); }
    function set(ids){ var valid=allIds(); var f=(ids||[]).filter(function(i){return valid.indexOf(i)>=0;}); SEL=(f.length&&f.length<items.length)?f:null; fire(); }
    function toggle(id){ if(!SEL) SEL=allIds(); var i=SEL.indexOf(id); if(i>=0) SEL.splice(i,1); else SEL.push(id); if(!SEL.length) SEL=null; fire(); }

    function renderBar(){
      if(!hostEl) return;
      injectCss();                                 // ensure styles exist even before the chooser opens
      hostEl.className='flsc-bar';
      hostEl.innerHTML='<span class="flsc-si">'+esc(opts.label||'Showing')+':</span> '+
        '<span>'+(isAll()?('All '+esc(unitPlural)+' ('+items.length+')'):(count()+' of '+items.length+' '+esc(unitPlural)))+'</span>'+
        '<button class="btn sm" data-flsc="open" style="margin-left:6px">Choose '+esc(unitPlural)+'</button>'+
        (!isAll()?'<button class="btn sm" data-flsc="all">Show all</button>':'');
      hostEl.querySelectorAll('[data-flsc]').forEach(function(b){
        b.addEventListener('click', function(){ var a=b.getAttribute('data-flsc'); if(a==='open') openChooser(); else if(a==='all') setAll(); });
      });
    }

    function chooserBody(){
      var head='<button class="flsc-x" data-flsc="close" aria-label="Close">×</button><h3 id="flsc-title"><span aria-hidden="true">📋</span> Choose '+esc(unitPlural)+'</h3>'+
        '<div class="small muted" style="margin-bottom:8px">Select one, several, or all. The whole tile follows your selection.</div>'+
        '<div class="flsc-qp"><button class="btn sm" data-flsc="all">All '+esc(unitPlural)+'</button>'+
          quickPicks.map(function(q,qi){ return '<button class="btn sm" data-flsc="qp" data-qpi="'+qi+'">'+esc(q.label)+'</button>'; }).join('')+'</div>';
      function row(it){ var id=idOf(it), on=has(id);
        return '<div class="flsc-pick'+(on?' on':'')+'" data-flsc="pick" data-id="'+esc(id)+'" role="checkbox" tabindex="0" aria-checked="'+(on?'true':'false')+'"><div><span class="flsc-ck" aria-hidden="true">'+(on?'✓':'·')+'</span> '+esc(labelOf(it))+(it.sub?'<div class="small muted" style="margin-left:24px">'+esc(it.sub)+'</div>':'')+'</div></div>'; }
      var list;
      if(groups&&groups.length){
        list=groups.map(function(g){ var gi=items.filter(g.match); if(!gi.length) return ''; return '<div class="flsc-sub">'+esc(g.label)+'</div>'+gi.map(row).join(''); }).join('');
      } else { list=items.map(row).join(''); }
      return head+list+'<button class="flsc-act" data-flsc="close"><span class="ico" aria-hidden="true">✅</span> Done <span class="small muted" style="margin-left:auto">'+count()+' selected</span></button>';
    }
    // (the bar is redrawn on every change, so focus goes back to its "Choose" button, found again, when the chooser closes)
    function openChooser(){ dlg.fallback=function(){ return hostEl ? hostEl.querySelector('[data-flsc="open"]') : null; }; setCard(chooserBody()); wireChooser(); }
    function refreshChooser(){ if(modalEl && modalEl.classList.contains('on') && document.getElementById('flsc-card')){ setCard(chooserBody()); wireChooser(); } }
    function wireChooser(){
      var card=document.getElementById('flsc-card'); if(!card) return;
      card.querySelectorAll('[data-flsc]').forEach(function(el){
        var a=el.getAttribute('data-flsc');
        el.addEventListener('click', function(){
          if(a==='close') closeModal();
          else if(a==='all') setAll();
          else if(a==='qp'){ var q=quickPicks[+el.getAttribute('data-qpi')]; if(q) set(q.ids); }
          else if(a==='pick') toggle(el.getAttribute('data-id'));
        });
      });
    }

    load();
    renderBar();
    onChange(selected(), isAll());                       // initial paint
    return { selected:selected, isAll:isAll, has:has, count:count, set:set, toggle:toggle, selectAll:setAll, openChooser:openChooser, refresh:renderBar };
  }

  window.FLScope = { create: create };
})();
