/* ════════════════════════════════════════════════════════════════
   fl-brief-router.js — TARS as router: cross-section daily brief.
   Reads the account's own brief from the FL API (GET /api/brief, W2-16) and returns
   {attn, brief}, each item routed to the owning SECTION LEAD with a one-line action and a
   tile to open:
       { sev:'red|amber', t, d, lead:{name,avatar}, co:{name,avatar}?, open:'<tileId>',
         emergency?, system?, alert? }
   app.js feeds these into the existing renderBriefGroup (ai.attn / ai.brief). The result also
   carries `feeds` ({watchlist:'ok'|'refused'|'withheld'|'not_set_up'|'down', ...}), `allClear`
   and `live`, so a screen can name a feed that did not answer instead of saying "all clear".

   • Honest: every item comes from the server, which builds it from this account's own records
     with each tile's own access rules (a member without the financials clearance gets the
     watchlist "refused" and late rent "withheld", never a figure). No sample file is read on
     any path: signed out, the brief is simply empty.
   • Emergency recipients come from the account's vendor and team records (TD-100/102). The
     Text / Email buttons open the device's own app (sms: / mailto:), prefilled. Nothing is
     sent by the server (KEEP-GATED).
   • "Today" is the browser's own day, sent as as_of (the server's clock is UTC).
   • The work-order approval threshold is the Maintenance tile's knob (saved per person), sent
     to the server so the brief and the tile agree.
   • Rent lateness uses the Rent Roll tile's knobs (grace_days, late_red_days, saved per person),
     read and clamped the way the Rent Roll reads them (fl-rent-roll.js settings) and sent, so the
     brief calls the same rent late as the Rent Roll screen. A knob not saved is not sent: the
     server's defaults are the Rent Roll's defaults.
   ════════════════════════════════════════════════════════════════ */
(function(){
  if (window.FLBriefRouter) return;

  var LEAD = {
    margo:{name:'Margo',avatar:'M'}, reed:{name:'Reed',avatar:'R'}, jordan:{name:'Jordan',avatar:'J'},
    dean:{name:'Dean',avatar:'D'}, scout:{name:'Scout',avatar:'S'}, tars:{name:'TARS',avatar:'T'},
    iris:{name:'Iris',avatar:'I'}, quinn:{name:'Quinn',avatar:'Q'}
  };
  // The tiles a brief item may open, written in the open:'<id>' shape so tests/flopen_ids.test.js
  // checks each one against config/layers.json. An id the server sends that is not here is dropped
  // (the item still shows, without an Open button) rather than becoming a button that does nothing.
  var TILES = [
    {open:'watchlist'}, {open:'deal-analyzer'}, {open:'rent-roll'}, {open:'maintenance'},
    {open:'insurance'}, {open:'document-navigator'}, {open:'calendar'}, {open:'recurring'},
    {open:'punch-list'}, {open:'compliance'}, {open:'legal'}, {open:'entities'},
    {open:'vendors-payables'}, {open:'loans-lenders'}, {open:'vendors-professionals'}, {open:'taxes'}
  ].map(function(x){ return x.open; });
  var FEEDS = ['watchlist','deadlines','rent','work_orders','insurance','drafts'];
  var SMS_RE = /^\+[0-9]{6,15}$/;
  var EMAIL_RE = /^[^\s@,;?&<>"'()]+@[^\s@,;?&<>"'()]+\.[^\s@,;?&<>"'()]+$/;

  function lsValues(prefix){
    // TD-264: the knobs are keyed by account ('<prefix><owner>::<account>'); read only this person's
    try{ var sfx=(window.FLState&&FLState.suffix) ? FLState.suffix() : '';
      for(var i=0;i<localStorage.length;i++){ var k=localStorage.key(i); if(k && k.indexOf(prefix)===0 && (!sfx || k.slice(-sfx.length)===sfx)){ var v=JSON.parse(localStorage.getItem(k)||'null'); if(v && v.values) return v.values; } } }catch(e){}
    return null;
  }
  function approvalThreshold(){
    var v=lsValues('tcc_tile_settings::maintenance::')||{};
    var n=(v.approval_threshold!=null && v.approval_threshold!=='') ? Number(v.approval_threshold) : NaN;
    return (isFinite(n) && n>=0 && n<=10000000) ? n : null;   // null: the server's default
  }
  // The Rent Roll's grace_days / late_red_days, as its screen reads them (fl-rent-roll.js intIn:
  // rounded, then held to the settings file's range). A knob not saved, or not a number, is left
  // out ({}), so the server's default (the Rent Roll's default) applies.
  function rentKnobs(){
    var v=lsValues('tcc_tile_settings::rent-roll::')||{}, out={};
    function one(key, lo, hi){
      var raw=v[key];
      if(raw===null || raw===undefined || raw==='') return;
      var n=Number(raw);
      if(!isFinite(n)) return;
      n=Math.round(n);
      out[key]=Math.min(hi, Math.max(lo, n));
    }
    one('grace_days', 0, 30);
    one('late_red_days', 1, 60);
    return out;
  }

  // 'YYYY-MM-DD' in the browser's own day (the day the person is living in), the same as the
  // Maintenance tile's wo-logic.js ymd. Sent as as_of so a deadline due today is not called
  // past due because the server's clock (UTC) has already rolled over to tomorrow.
  function localDay(d){
    var m=d.getMonth()+1, day=d.getDate();
    return d.getFullYear()+'-'+(m<10?'0':'')+m+'-'+(day<10?'0':'')+day;
  }

  function empty(feeds, live){ return { attn:[], brief:[], feeds:feeds||{}, allClear:false, live:!!live }; }
  function lead(key){ return LEAD[String(key||'').toLowerCase()] || null; }
  function list(a){ return Array.isArray(a) ? a : []; }

  function alertFor(it){
    var c=it.contacts; if (!c) return undefined;
    var sms=list(c.sms).filter(function(p){ return SMS_RE.test(String(p)); });
    var email=list(c.email).filter(function(e){ return EMAIL_RE.test(String(e)); });
    if (!sms.length && !email.length) return undefined;
    return { channels:['sms','email'], to:(it.emergency?'management + maintenance':'contacts'),
             names:list(c.names).map(String).join(', '), sms:sms.join(','), email:email.join(','),
             subject:String(c.subject||it.title||''), body:String(c.body||it.title||'') };
  }

  // One server item -> one board item (the contract renderBriefGroup draws).
  function toItem(it){
    var out = { sev:(it.sev==='red'?'red':'amber'), t:String(it.title||''), d:String(it.detail||''),
                lead:(lead(it.lead)||LEAD.tars), open:(TILES.indexOf(it.open)>=0 ? it.open : null) };
    var co=lead(it.co); if (co) out.co=co;
    if (it.emergency){ out.emergency=true; if (it.system) out.system=String(it.system); }
    var al=alertFor(it); if (al) out.alert=al;
    return out;
  }

  // The API answer -> {attn, brief, feeds, allClear, live}. Red items go to Needs-Attention,
  // emergencies pinned to its top; amber items to Today's Brief.
  function fromBrief(body){
    if (!body || typeof body!=='object') return empty({}, false);
    var feeds={};
    FEEDS.forEach(function(f){ var s=body.feeds && body.feeds[f]; if (s && s.status) feeds[f]=String(s.status); });
    var emerg=[], attn=[], brief=[];
    list(body.items).forEach(function(raw){
      if (!raw || typeof raw!=='object' || !raw.title) return;
      var it=toItem(raw);
      if (it.emergency) emerg.push(it); else if (it.sev==='red') attn.push(it); else brief.push(it);
    });
    return { attn:emerg.concat(attn), brief:brief, feeds:feeds, allClear:body.all_clear===true, live:true };
  }

  function build(){
    // Signed out (or no API client): nothing to read and nothing invented.
    if (!(window.flApi && flApi.callX && flApi.authed && flApi.authed())) return Promise.resolve(empty({}, false));
    var n=approvalThreshold(), rk=rentKnobs();
    var path='/api/brief?as_of='+encodeURIComponent(localDay(new Date()))
      +(n!=null ? ('&wo_approval='+encodeURIComponent(String(n))) : '')
      +(rk.grace_days!=null ? ('&grace_days='+encodeURIComponent(String(rk.grace_days))) : '')
      +(rk.late_red_days!=null ? ('&late_red_days='+encodeURIComponent(String(rk.late_red_days))) : '');
    return new Promise(function(res){ res(flApi.callX('GET', path)); }).then(function(r){
      if (!r || !r.ok){
        var st=(r && (r.status===401 || r.status===403)) ? 'refused' : 'down';
        return empty({ brief:st }, false);
      }
      return fromBrief(r.data);
    }).catch(function(){ return empty({ brief:'down' }, false); });
  }

  window.FLBriefRouter = { build: build, fromBrief: fromBrief };
})();
