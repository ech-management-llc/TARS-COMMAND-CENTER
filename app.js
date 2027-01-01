/* ════════════════════════════════════════════════════════════════
   TCC — Platform v1 · CORE
   Generic. Reads config/tenant.json + config/layers.json and renders
   the home from the registry. ZERO tenant specifics live in this file —
   everything ECH-flavored is in the config + the /layers folders.

   Add a layer = drop a folder in /layers/ + add one entry to
   config/layers.json. No edit here. (See /layers/_TEMPLATE/README.md.)
   ════════════════════════════════════════════════════════════════ */

/* ── PWA ──
   Register the offline-shell service worker in production. On localhost we
   SKIP it (and unregister any prior dev SW) so local edits are never served
   stale from the cache-first SW. */
if ('serviceWorker' in navigator) {
  const isLocal = ['localhost','127.0.0.1','0.0.0.0'].includes(location.hostname);
  if (isLocal) {
    navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => r.unregister())).catch(() => {});
  } else {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
  }
}

/* ── tiny helpers ── */
const $ = (id) => document.getElementById(id);
function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function pct(v){ if (v==null||isNaN(v)) return '—'; return (Math.round(Number(v)*10)/10).toFixed(1) + '%'; }
function fmtMoney(n){
  if (n===null||n===undefined||n===''||isNaN(n)) return '—';
  n = Number(n); const a = Math.abs(n);
  if (a >= 1e6) return '$' + (n/1e6).toFixed(2) + 'M';
  if (a >= 1e3) return '$' + (n/1e3).toFixed(1) + 'K';
  return '$' + n.toLocaleString('en-US');
}
function fmtTs(iso){
  if (!iso) return '—';
  const dt = new Date(iso);
  if (isNaN(dt.getTime())) return String(iso);
  return dt.toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',hour12:true}) ;
}
function isStale(ts, hours){ if(!ts) return false; const t=new Date(ts).getTime(); if(isNaN(t)) return false; return (Date.now()-t) > (hours||48)*3600*1000; }
function timeOfDay(){ const h=new Date().getHours(); return h<12?'morning':h<17?'afternoon':'evening'; }

/* ── runtime state ── */
const STATE = {
  tenant: null,
  registry: null,
  county: null,
  data:   { fl:null, reventure:null, census:null, dealcheck:null },
  area:   null,                     // the picked county {v, state, county, fips} (W3-10: saved per person, 'market_area')
  market: null,                     // GET /api/market/indicators for that place: {seq, geo, r, status, byId} (W3-10)
  briefRouter: null,                // TARS cross-section brief items, read from GET /api/brief by shared/fl-brief-router.js
  status: { fl:'pending' },         // 'pending' | 'ok' | 'down'
  lastGoodKey: 'tcc_fl_last_success'
};

/* ════════════════════════════════════════════════════════════════
   BOOT
   ════════════════════════════════════════════════════════════════ */
const BOOT_REFRESH_CAP_MS = 4000;   // the longest the board waits at startup for the sign-in service
async function boot(){
  try {
    const [tenant, registry] = await Promise.all([
      fetch('./config/tenant.json', {cache:'no-store'}).then(r=>r.json()),
      fetch('./config/layers.json', {cache:'no-store'}).then(r=>r.json())
    ]);
    STATE.tenant = tenant;
    STATE.registry = registry;
  } catch(e){
    $('home').innerHTML = '<div class="note" style="color:var(--red)">Could not load the layer registry (config/*.json). The home renders from these files — check they are present.</div>';
    return;
  }
  applyBranding();
  noticeGoogleReturn();
  noticeBillingReturn();
  // Login gates the app (productized). If no session, show the light sign-in.
  // A real account's session with no live API token is not a session (see Auth below): end it and say so.
  // A stored token past its hour is settled HERE, before the board is drawn, so a session the sign-in service
  // has ended never shows the board first. A network failure settles nothing and the board opens as before;
  // a sign-in service that does not answer is not waited on past BOOT_REFRESH_CAP_MS — if its refusal arrives
  // later, fl-auth.js announces it and syncSignIn() brings the gate up then.
  // The verdict is asked for whenever a token is PRESENT — not only when the record is real: a token with no record
  // (or a local demo's) is about to be trusted by followToken, and must be refreshed first or the board draws and
  // the first read lands the "session ended" form over it.
  try {
    if (Auth.canTell() && flAuth.token && flAuth.token() && flAuth.needsRefresh && flAuth.needsRefresh())
      await Promise.race([flAuth.refresh(), new Promise(r => setTimeout(r, BOOT_REFRESH_CAP_MS))]);
  } catch(e){}
  endDeadSession();
  followToken();   // a live token with no record (signed in on "Get set up", or in another tab) is a sign-in: the record is built from it
  const begin = () => { followToken(); startApp(); openBillingReturn(); };
  if (!Auth.session()) { renderLoginGate({ onSignedIn: begin }); return; }
  begin();
}

/* ── W5-04: back from Stripe (?billing=success|cancel|portal, W5-03b's success_url / cancel_url / portal return_url).
   The query is scrubbed at once (a reload must not repeat it) and, once the board is up, Plans & Billing opens with
   the return in its hash (#return-success / #return-cancel / #return-portal: the shape openDrill accepts). The tile
   says what happened and reads the plan again; the address itself never turns anything on. ── */
let billingReturn = null;
function noticeBillingReturn(){
  let q;
  try { q = new URLSearchParams(location.search); } catch(e){ return; }
  const b = q.get('billing');
  if (!b) return;
  billingReturn = (b === 'success' || b === 'cancel' || b === 'portal') ? b : null;
  try { history.replaceState(null, '', location.pathname); } catch(e){}
}
function openBillingReturn(){
  const b = billingReturn;
  billingReturn = null;
  if (!b) return;
  const pb = layerById('plans-billing');
  if (pb && pb.drilldown) openLayer('plans-billing', { hash: '#return-' + b });
}

/* ── post-callback landing (?google=connected|error&reason=…) from the Google connect flow.
   One honest banner, then the query is scrubbed so a reload doesn't repeat it. ── */
function noticeGoogleReturn(){
  let q;
  try { q = new URLSearchParams(location.search); } catch(e){ return; }
  const g = q.get('google');
  if (!g) return;
  const REASONS = {
    consent_denied: 'you backed out at the Google consent screen',
    bad_state: 'the connect link expired — start again from System Requirements',
    not_owner: 'only the Tenant-Owner can connect Google',
    exchange_failed: 'Google rejected the exchange — try again',
    no_refresh_token: 'Google returned no offline token — try again (re-consent)',
    insufficient_scope: 'Gmail or Calendar access was unchecked at consent — reconnect and leave all boxes checked',
    userinfo_failed: 'could not read the account identity from Google',
    missing_params: 'the callback arrived incomplete — try again',
    server_config: 'the server is missing its Google/encryption config',
    // W5-07: the calendar-writing upgrade's refusals (the API's callback upgrade branch)
    write_not_granted: 'calendar writing was not allowed at the Google screen, so the connection stays read-only',
    account_mismatch: 'a different Google account answered; the connected account is unchanged',
    writes_off: 'calendar writing is turned off on the server',
    not_connected: 'Google is not connected; connect it first',
    needs_update: 'this needs a database update that has not been applied yet',
  };
  const reason = q.get('reason') || '';
  const WRITE_REASONS = { write_not_granted:1, account_mismatch:1, writes_off:1, not_connected:1, needs_update:1 };
  const ok = g === 'connected' || g === 'write_granted';
  const known = Object.prototype.hasOwnProperty.call(REASONS, reason);
  const msg = g === 'write_granted'
    ? '✅ Calendar writing is allowed. An item you approve in the app can now be added to your Google Calendar.'
    : ok
    ? '✅ Google connected — the Inbox tile, Calendar rows, and the brief Email section are live.'
    // RC-2: the shared reasons (consent_denied, bad_state, exchange_failed, ...) come back from BOTH the first connect and
    // the calendar-writing upgrade, with no word of which. Every refusal returns before the stored connection is touched,
    // so the general prefix must not suggest an existing connection was lost.
    : (known && WRITE_REASONS[reason] ? '⚠️ Calendar writing was not turned on — ' : '⚠️ Google did not finish — ')
      + (known ? REASONS[reason] : 'try again from System Requirements') + '.'
      + (known && WRITE_REASONS[reason] ? '' : ' Nothing already connected was changed.');
  // W5-07: the Connections tile shows the same return in its Google card. The query is scrubbed below (so a reload
  // doesn't repeat the banner), so hand the tile the two slugs first — slugs only, never free text from the address,
  // and for a few minutes only; the tile takes it once.
  const slug = s => (/^[a-z_]{1,40}$/.test(String(s || '')) ? String(s) : '');
  try { window.FL_GOOGLE_RETURN = { google: slug(g), reason: slug(reason), at: Date.now() }; } catch(e){}
  const bar = document.createElement('div');
  bar.setAttribute('role','status');
  bar.style.cssText = 'position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:9999;'+
    'max-width:92vw;padding:10px 16px;border-radius:10px;font:600 13px/1.4 system-ui,sans-serif;'+
    (ok ? 'background:var(--greenbg,#0d1f16);color:var(--green,#34d399);border:1px solid #1c4d3e'
        : 'background:var(--redbg,#2a1215);color:var(--red,#f87171);border:1px solid #5a1f1f');
  bar.textContent = msg;
  document.body.appendChild(bar);
  setTimeout(() => { try{ bar.remove(); }catch(e){} }, 9000);
  try { history.replaceState(null, '', location.pathname); } catch(e){}
}

function startApp(){
  const s = Auth.session();
  STATE.user = s;
  applySessionRole(s);
  if (window.Agents) Agents.init(STATE);         // global TARS + per-layer employees
  syncArea();           // W3-10: the first paint uses this person's browser copy of their county
  renderChrome();
  renderHome();
  loadBoardSetup();     // TD-262: the account's setup state (the first paint used this person's browser copy)
  loadMarketArea();     // W3-10: this person's county, as their account has it (repaints when it lands)
  loadEmployees();      // the server's AI-employee roster: "hired" as the server has it
  fetchAll();
  loadApprovals();      // W3-10: the "N to review" badge (W3-08's inbox)
  recheckAccess();      // the first read of the access fact, in the same one-at-a-time slot as every later one — and of
                        // the server role (TD-101, GET /api/me: loadRole), read again with it every time
  wireGlobalControls();
  renderOfflineBanner();
  loadBriefRouter();
  if (window.flAuth && flAuth.mountReportButton) flAuth.mountReportButton();  // "Report an issue" (bug-capture)
}

/* ── ROLE (TD-101) ──
   A real account's role is the one the SERVER resolved, read from GET /api/me — never a role saved in this browser
   and never a default of 'owner' (the 2026-07-13 incident: the header said "Owner" for the platform account). Until
   /api/me answers the board says "Checking role…"; when it cannot be read — not deployed yet (404), refused, slow,
   offline — the board keeps today's full board and says "Role unknown". Hiding a tile is never access control: the
   server enforces every read and write (TD-101). A local demo session ({demo:true}, no token) keeps the role picked on
   the sign-in form — it is labelled a demo and reaches no account.
   Board roles: 'owner' (server owner, or the platform account), 'member' (server 'user'), 'unknown'; the local demo
   adds its own 'admin' / 'viewer' / 'field'. */
const ROLE_WAIT_MS = 3000;            // past this the label says "Role unknown"; a later answer still lands
const SERVER_ROLE_LABEL = { genesis:'Platform account', owner:'Owner', user:'Member', api_service:'Service account', '':'Account not set up' };
const DEMO_ROLE_LABEL = { owner:'Owner (demo)', admin:'Admin (demo)', staff:'Staff (demo)', viewer:'Read-only (demo)', field:'Field (demo)', member:'Member (demo)' };
let roleSeq = 0;
function applySessionRole(s){
  const real = Auth.isReal(s);
  STATE.me = null; STATE.serverRole = null;
  STATE.roleState = real ? 'pending' : 'demo';
  STATE.role = real ? 'unknown' : ((s && s.role) || 'unknown');
  STATE.scope = real ? null : ((s && s.scope) || null);   // field role → a single layer id (local demo only)
  if (STATE.user) delete STATE.user.access;
  if (STATE.tenant) STATE.tenant.current_role = STATE.role;
}
function boardRoleOf(serverRole){
  if (serverRole === 'owner' || serverRole === 'genesis') return 'owner';
  if (serverRole === 'user' || serverRole === 'api_service' || serverRole === '') return 'member';
  return 'unknown';
}
function roleLabelText(){
  if (STATE.roleState === 'server') return SERVER_ROLE_LABEL[STATE.serverRole] || 'Role unknown';
  if (STATE.roleState === 'pending') return 'Checking role…';
  if (STATE.roleState === 'demo') return DEMO_ROLE_LABEL[STATE.role] || 'Demo';
  return 'Role unknown';
}
// r = the status-carrying answer to GET /api/me. Drives STATE.role, STATE.serverRole and STATE.user.access.
function applyMe(r){
  const before = [STATE.role, STATE.serverRole, STATE.roleState].join('|');
  if (r && r.ok && r.data && typeof r.data.role === 'string'){
    const me = r.data;
    STATE.me = me; STATE.serverRole = me.role; STATE.roleState = 'server';
    STATE.role = boardRoleOf(me.role);
    // A member's access is per COMPANY (the server's entity grants), not per tile: the board does not hide areas from
    // them on a guess — every tile shows only the rows of the companies granted (server-enforced). The codes are kept
    // for screens that name them.
    if (STATE.user){
      if (STATE.role === 'member') STATE.user.access = { entity_codes: Array.isArray(me.entity_codes) ? me.entity_codes.slice() : [] };
      else delete STATE.user.access;
    }
  } else if (STATE.roleState === 'server' && STATE.me){
    return false;   // a re-read that said nothing (offline, slow, a 5xx) does not wipe the role the server gave this visit
  } else {
    STATE.me = null; STATE.serverRole = null;
    STATE.roleState = (r && r.status === 404) ? 'not-deployed' : 'unknown';
    STATE.role = 'unknown';
    if (STATE.user) delete STATE.user.access;
  }
  if (STATE.tenant) STATE.tenant.current_role = STATE.role;
  const changed = [STATE.role, STATE.serverRole, STATE.roleState].join('|') !== before;
  if (changed && STATE.registry && $('verbar')){ renderChrome(); renderHome(); }
  if (changed && STATE.role === 'member'){ loadTeamMe(); loadBoardView(); }   // W3-10: the member home's access strip and view choice
  return changed;
}
function loadRole(){
  if (!Auth.isReal(STATE.user)) return Promise.resolve(null);
  const seq = ++roleSeq;
  if (!(window.flMe && flMe.read && boardSignedIn())){ applyMe(null); return Promise.resolve(null); }
  setTimeout(() => {
    if (seq === roleSeq && STATE.roleState === 'pending'){ STATE.roleState = 'unknown'; if ($('verbar')) renderChrome(); }
  }, ROLE_WAIT_MS);
  return flMe.read().then(r => { if (seq === roleSeq) applyMe(r); return r; }, () => { if (seq === roleSeq) applyMe(null); return null; });
}

/* ── OFFLINE ──
   While the browser says it is offline the board says so in a banner, and every setup or create control refuses before
   anything is sent: nothing is queued to replay later (money and records must never be replayed blind). */
const OFFLINE_BANNER = 'You’re offline — showing what was last loaded; nothing you change can be saved until you’re back.';
const OFFLINE_NOT_SAVED = 'You’re offline — not saved. Nothing you change can be saved until you’re back online.';
function isOffline(){ try { return typeof navigator !== 'undefined' && navigator.onLine === false; } catch(e){ return false; } }
function offlineRefusal(){ return isOffline() ? OFFLINE_NOT_SAVED : ''; }
window.flOffline = { refusal: offlineRefusal, isOffline: isOffline };
function renderOfflineBanner(){
  let bar = $('offline-banner');
  if (!isOffline()){ if (bar) bar.remove(); return; }
  if (bar) return;
  bar = document.createElement('div');
  bar.id = 'offline-banner';
  bar.setAttribute('role','status');
  bar.style.cssText = 'position:sticky;top:0;z-index:9998;margin:0 0 8px;padding:9px 14px;border-radius:10px;'+
    'background:#2a2412;color:#f6c453;border:1px solid #5a4a1f;font:600 13px/1.4 system-ui,sans-serif;text-align:center';
  bar.textContent = OFFLINE_BANNER;
  document.body.insertBefore(bar, document.body.firstChild);
}

// TARS as router: read the cross-section brief from GET /api/brief, then repaint so it shows in the Daily Brief.
function loadBriefRouter(){
  if (!(window.FLBriefRouter && FLBriefRouter.build)) return;
  FLBriefRouter.build().then(function(r){
    if (!r) return;
    STATE.briefRouter = r;
    if (STATE.registry) renderHome();
  }).catch(function(){});
}

function applyBranding(){
  const b = (STATE.tenant.branding)||{};
  if (b.accent) document.documentElement.style.setProperty('--accent', b.accent);
  document.title = (b.title? b.title+' ' : '') + 'Command Center';
}

/* ════════════════════════════════════════════════════════════════
   AUTH (light, plug-and-play — magic-link / simple sign-in).
   Honest: this is a CLIENT-SIDE demo gate for the static build; real
   verification wires to Foundation Layer Supabase / a magic-link backend
   at production. Session is per-browser.
   ════════════════════════════════════════════════════════════════ */
const AUTH_KEY = 'tcc_session';
const Auth = {
  session(){ try { return JSON.parse(localStorage.getItem(AUTH_KEY)||'null'); } catch(e){ return null; } },
  signIn(sess){ try { localStorage.setItem(AUTH_KEY, JSON.stringify(sess)); } catch(e){} },
  signOut(){ try { localStorage.removeItem(AUTH_KEY); } catch(e){} },
  // ONE sign-in fact. There used to be two — this per-browser record, which let a person onto the board and
  // never ended, and the API token (flApi.authed()), which every data screen needs and which a refused refresh
  // deletes. They could disagree for weeks: the board said "Owner" while the tiles said "sign in required".
  // The API token is the authority; for a real account this record FOLLOWS it. A local demo session
  // ({demo:true} — "Continue without an account") never had a token and never claimed one, so it stands.
  isReal(s){ return !!s && s.demo !== true; },
  // false when the scripts that hold the token did not load: then nothing can be concluded, and nothing is.
  canTell(){ return !!(window.flApi && flApi.authed && window.flAuth && flAuth.markEnded); },
  // true when `s` claims a real sign-in that the API token no longer backs
  dead(s){ return this.isReal(s) && this.canTell() && !flApi.authed(); },
  // WHOSE sign-in: the address a record names, and the address the live token was issued to ('' = not known)
  addr(s){ return String((s && (s.contact || s.email)) || '').trim().toLowerCase(); },
  // The stored address first; a token stored by the supabase-js path has none, so then the token's own `email` claim
  // (the payload decoded, nothing verified — the API verifies); '' when neither can be read.
  tokenAddr(){
    if (!(this.canTell() && flApi.authed())) return '';
    let who = (flAuth.email && flAuth.email()) || '';
    if (!who && flApi.token){
      try {
        const part = String(flApi.token() || '').split('.')[1] || '';
        const claims = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
        who = (claims && typeof claims.email === 'string') ? claims.email : '';
      } catch(e){ who = ''; }
    }
    return String(who || '').trim().toLowerCase();
  }
};

// The token decides WHO as well as WHETHER. Two accounts taking turns in one browser used to leave a tab naming
// the first person while everything pressed in it was sent as the second. At startup the board's record is
// rewritten to name the account the live token belongs to (a local demo record with a live token is, in fact,
// signed in — and so is a live token with NO record: a sign-in on the "Get set up" page or in another tab writes
// the token and not the board's record, so the record is built from the token, in the shape a sign-in here would
// write); while running, the page is reloaded when that account changes under it (accountMoved, below).
function followToken(){
  const s = Auth.session(), who = Auth.tokenAddr();
  if (!who || (s && Auth.isReal(s) && Auth.addr(s) === who)) return;
  // only a REAL record carries anything over (its tenant); a local demo's role and scope are not the account's. A real
  // record stores no role at all: the role is the server's (GET /api/me, loadRole) — TD-101.
  const next = Object.assign({ tenant: (STATE.tenant && STATE.tenant.tenant_id) || 'default' }, Auth.isReal(s) ? s : {},
    { name: who.split('@')[0], contact: who, supabase: true, at: new Date().toISOString() });
  delete next.demo; delete next.role; delete next.scope; delete next.access;
  Auth.signIn(next);
}
// W5-08: the magic-link result (flAuth.linkSession, settled once at load) is taken once per page; see renderLoginGate.
let _linkTaken = false;
const MAGIC_LINK_EXPIRED = 'That sign-in link has expired or was already used. Ask for a new one.';
// true when a live token names an account other than the one this window is presenting
function accountMoved(){
  const who = Auth.tokenAddr();
  return !!who && !!STATE.user && (!Auth.isReal(STATE.user) || Auth.addr(STATE.user) !== who);
}

// A real session whose token is gone. `STATE.user` is the session this window is presenting (once the app runs);
// the stored record is what the next page load would present. If either is real and tokenless, the board must
// stop saying "signed in". When the stored record outlived its token the session ENDED, and the note every
// window reads is left behind (fl-auth.js ENDED_KEY) so the gate and the tiles say so; when the record is gone
// too, the person signed out in another tab, and the plain gate is the truth. Returns true when it ended one.
function endDeadSession(){
  const stored = Auth.session();
  if (!Auth.dead(STATE.user || stored)) return false;
  if (stored && !flAuth.ended()) flAuth.markEnded(stored.contact || stored.email || '');
  Auth.signOut();
  return true;
}

// The token can die while the board is up: a refresh the sign-in service refuses — here, inside a tile, or in
// another tab. The board must not go on presenting the person as signed in, so the gate comes up over whatever
// is open (nothing underneath is reloaded or cleared) and signing in again returns to it.
let _syncingSignIn = false;                     // ending a session announces itself; do not answer our own announcement
function syncSignIn(){
  if (_syncingSignIn || $('login-gate')) return;   // already deciding, or already asking
  _syncingSignIn = true;
  try {
    const was = STATE.user;                     // whose screen this is: the record this window presents
    if (!endDeadSession()) return;
    closeSetupModal();
    renderLoginGate({ onSignedIn: () => resumeAfterSignIn(was) });
  } finally { _syncingSignIn = false; }
}
// Signed in again mid-visit. The SAME person returns to the page exactly as they left it — nothing is redrawn,
// so nothing they typed is lost — and the app is never started a second time (that would wire every global
// listener twice). ANYONE ELSE — another address, a new account, a different local demo — gets a fresh page: the
// open tile, the chat, the cached brief and the figures on screen belong to the person whose session ended, and
// none of it may stay under a new name. `was` is the record this window was presenting when the form came up; a
// local demo that enters the SAME demo again (same role, same scope) is the same person and keeps the page too.
// WHO signed in is the token's account (Auth.tokenAddr), as everywhere else in the round — not the stored record,
// which another tab's local demo can hold at that moment; the record is made to follow the token (followToken).
// Returns 'reloading' when it reloads, so the form stays up until the page goes.
function resumeAfterSignIn(was){
  let s = Auth.session(); if (!s) return;
  const same = !!was && (Auth.isReal(was)
    ? (!!Auth.addr(was) && Auth.tokenAddr() === Auth.addr(was))
    : (s.demo === true && (s.role||null) === (was.role||null) && (s.scope||null) === (was.scope||null)));
  if (!same){ location.reload(); return 'reloading'; }
  followToken(); s = Auth.session() || s;   // the record this window adopts names the token's account
  STATE.user = s;
  refreshIdentity();   // the corner says "signed in" now, not after the next read answers (it said "not signed in" when the session ended)
  if (Auth.isReal(s)){ if (STATE.me) applyMe({ ok:true, status:200, data: STATE.me }); loadRole(); }   // the new record object gets the role it had; then it is read again
  loadBoardSetup();    // the account's setup state, read again now that a token is back
  loadMarketArea();    // W3-10: this person's county, read again
  loadEmployees();
  fetchAll();
  loadApprovals();
  if (STATE.role === 'member'){ loadTeamMe(); loadBoardView(); }
  if (fieldHomeOn()) loadFieldHome();
  checkNewOperator();
  if (window.flAuth && flAuth.mountReportButton) flAuth.mountReportButton();
}

// First-run gates (Phase 2 + polish). Two DISTINCT states so "explore" is never a one-way door:
//  - explored: the user chose to roam ("explore on my own") — unlocks the board, but setup is NOT done.
//  - setupComplete: setup is genuinely finished (Phase 3 sets it). The persistent "Set up with TARS"
//    entry shows until THIS is true, so the user can always return to setup after exploring.
//
// TD-262: these and the per-area flags below used to be plain browser keys (fl_explored, fl_setup_complete,
// fl_area_active_<g>, fl_area_hire_<g>), so a second machine or a private window got a factory board and two people
// sharing a browser shared one board. They now live in ONE object on the signed-in person's account, tile-state key
// 'board_setup' through FLState (shared/fl-state.js), with FLState's per-person browser copy for the first paint and
// for a signed-out visit:
//   { v:1, areas:{ <group>:{ active:bool, hire:'hire'|'skip'|null } }, explored:bool, setup_complete:bool }
// The old browser keys are adopted ONCE — pushed up as the first server row of the first person who signs in on this
// browser after this ships (assumed to be theirs: the TD-262 ruling) — and then removed. Signed out, they are only the
// starting picture and stay where they are, so the person they belong to can still carry them up.
const BOARD_KEY = 'board_setup', BOARD_LS = 'fl_board_setup_v1';
const LEGACY_BOARD = { explored:'fl_explored', complete:'fl_setup_complete', active:'fl_area_active_', hire:'fl_area_hire_' };
const AREA_ID_RE = /^[a-z0-9_-]{1,40}$/;
let BOARD = null;            // this visit's copy, once read (null = not read yet: boardNow() falls back)
let boardSource = 'none';    // 'server' | 'migrated' | 'local' | 'none' — where BOARD came from
let boardSeq = 0;            // each read numbered: an answer older than the newest ask never lands
function emptyBoard(){ return { v:1, areas:{}, explored:false, setup_complete:false }; }
function normalizeBoard(v){
  const out = emptyBoard();
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  out.explored = v.explored === true;
  out.setup_complete = v.setup_complete === true;
  const a = (v.areas && typeof v.areas === 'object' && !Array.isArray(v.areas)) ? v.areas : {};
  Object.keys(a).forEach(g => {
    if (!AREA_ID_RE.test(g)) return;
    const x = (a[g] && typeof a[g] === 'object') ? a[g] : {};
    const hire = (x.hire === 'hire' || x.hire === 'skip') ? x.hire : null;
    const active = x.active === true;
    if (active || hire) out.areas[g] = { active: active, hire: hire };
  });
  return out;
}
// The pre-TD-262 browser keys as one board_setup object, or null when this browser holds none of them.
function legacyBoardSetup(){
  let found = false;
  const raw = emptyBoard();
  try {
    if (localStorage.getItem(LEGACY_BOARD.explored) === 'true'){ raw.explored = true; found = true; }
    if (localStorage.getItem(LEGACY_BOARD.complete) === 'true'){ raw.setup_complete = true; found = true; }
    for (let i = 0; i < localStorage.length; i++){
      const k = localStorage.key(i); if (!k) continue;
      if (k.indexOf(LEGACY_BOARD.active) === 0 && localStorage.getItem(k) === 'true'){
        const g = k.slice(LEGACY_BOARD.active.length);
        if (AREA_ID_RE.test(g)){ (raw.areas[g] = raw.areas[g] || {}).active = true; found = true; }
      } else if (k.indexOf(LEGACY_BOARD.hire) === 0){
        const g = k.slice(LEGACY_BOARD.hire.length), h = localStorage.getItem(k);
        if (AREA_ID_RE.test(g) && (h === 'hire' || h === 'skip')){ (raw.areas[g] = raw.areas[g] || {}).hire = h; found = true; }
      }
    }
  } catch(e){ return null; }
  return found ? normalizeBoard(raw) : null;
}
function clearLegacyBoardKeys(){
  try {
    const rm = [];
    for (let i = 0; i < localStorage.length; i++){
      const k = localStorage.key(i);
      if (k && (k.indexOf(LEGACY_BOARD.active) === 0 || k.indexOf(LEGACY_BOARD.hire) === 0)) rm.push(k);
    }
    rm.forEach(k => localStorage.removeItem(k));
    localStorage.removeItem(LEGACY_BOARD.explored); localStorage.removeItem(LEGACY_BOARD.complete);
  } catch(e){}
}
function boardSignedIn(){ return !!(window.flApi && flApi.authed && flApi.authed()); }
// What the board shows right now: this visit's read copy; before that answers, this person's browser copy (so the first
// paint is not a "locked" flash), else — signed out — the old browser keys as the starting picture.
function boardNow(){
  if (BOARD) return BOARD;
  let local = null;
  try { local = (window.FLState && FLState.local) ? FLState.local(BOARD_LS) : null; } catch(e){ local = null; }
  if (local) return normalizeBoard(local);
  return legacyBoardSetup() || emptyBoard();
}
// Read the account's copy (startApp, and again after a sign-in that keeps the page). Repaints when it lands.
function loadBoardSetup(){
  if (!(window.FLState && FLState.loadOrAdopt)) return Promise.resolve(null);
  const seq = ++boardSeq;
  return FLState.loadOrAdopt(BOARD_KEY, BOARD_LS, legacyBoardSetup).then(r => {
    if (seq !== boardSeq || !r) return r;
    const before = JSON.stringify(boardNow());
    if (r.source === 'server' || r.source === 'migrated'){
      BOARD = normalizeBoard(r.value); boardSource = r.source;
      clearLegacyBoardKeys();                       // the account holds it now: the old browser keys are done
    } else if (r.source === 'local'){
      BOARD = normalizeBoard(r.value); boardSource = 'local';
    } else if (boardSignedIn()){
      BOARD = emptyBoard(); boardSource = 'none';   // the account has no row and this browser had nothing to adopt
    } else {
      BOARD = legacyBoardSetup() || emptyBoard(); boardSource = 'local';
    }
    if (JSON.stringify(BOARD) !== before && STATE.registry) refreshBoard();
    return r;
  }).catch(() => null);
}
// The account's board_setup as an approval just wrote it (the Employees drill-in hands on the approve answer's copy,
// W4-04a C-2): adopted at once, so a setup click made before the re-read answers builds on it, not on the old areas.
// Anything that is not a plain object is ignored; a read already in flight is dropped (the one asked for next lands).
function adoptBoardSetup(v){
  if (!v || typeof v !== 'object' || Array.isArray(v) || !boardSignedIn()) return false;
  ++boardSeq;
  const before = JSON.stringify(boardNow());
  BOARD = normalizeBoard(v); boardSource = 'server';
  try { if (window.FLState && FLState.setLocal) FLState.setLocal(BOARD_LS, BOARD); } catch(e){}
  if (JSON.stringify(BOARD) !== before && STATE.registry) refreshBoard();
  return true;
}
// Change the board's setup state. Refused, with nothing changed, while the browser is offline. Otherwise the board
// repaints at once and the account's copy is written; resolves to what happened, for the screen to say:
//   { ok:true }                              saved to the account
//   { ok:false, offline:true, msg }          refused: offline, nothing changed
//   { ok:false, local:true, status, msg }    signed out: kept on this browser only; signed in and the account refused / was
//                                            unreachable: shown until the page is reloaded (the account is the record)
function setBoard(mutate){
  const off = offlineRefusal();
  if (off) return Promise.resolve({ ok:false, offline:true, msg: off });
  ++boardSeq;                                       // a read asked for before this change never lands over it (C-2)
  const next = normalizeBoard(JSON.parse(JSON.stringify(boardNow())));
  mutate(next);
  BOARD = normalizeBoard(next);
  if (STATE.registry) refreshBoard();
  if (!(window.FLState && FLState.saveNow)) return Promise.resolve({ ok:false, local:true, status:0, msg: boardSaveWords({ ok:false, status:0 }) });
  return FLState.saveNow(BOARD_KEY, BOARD_LS, BOARD).then(r => {
    if (r && r.ok){ boardSource = 'server'; return { ok:true }; }
    return { ok:false, local:true, status: (r && r.status) || 0, msg: boardSaveWords(r) };
  }, () => ({ ok:false, local:true, status:0, msg: boardSaveWords(null) }));
}
// What a setup save that did not reach the account means, in plain words.
function boardSaveWords(r){
  if (!boardSignedIn()) return 'Saved on this browser only — you’re not signed in, so it isn’t on your account.';
  const st = r && r.status;
  return 'Not saved to your account just now'+(st ? ' (the server answered '+st+')' : ' (the server couldn’t be reached)')+
    ' — it shows here only until this page is reloaded, then it’s gone. Try again in a moment.';
}
function boardArea(b, g){ return b.areas[g] || (b.areas[g] = { active:false, hire:null }); }

function setupComplete(){ return boardNow().setup_complete === true; }
function explored(){ return boardNow().explored === true; }
// Demo/sandbox accounts (seed_demo.py). The demo login exists to SHOW the full board on labeled
// sample data, so it lands unlocked (no setup gate) and surfaces the SAMPLE-DATA banner.
const DEMO_ACCOUNTS = ['demo@foundationlayerhq.com'];
// The demo login + the pre-bash synthetic tenants (*@prebash.foundationlayerhq.com) are all
// sample/sandbox accounts — treated identically for the SAMPLE banner + unlocked board + funnel suppression.
function isDemoAccount(){
  try{
    const em = ((STATE.user && STATE.user.contact) ||
                (window.flAuth && flAuth.email && flAuth.email()) || '').toLowerCase();
    return !!em && (DEMO_ACCOUNTS.indexOf(em) !== -1 || /@prebash\.foundationlayerhq\.com$/.test(em));
  }catch(e){ return false; }
}
// A member (the server's 'user' role, /api/me) does not set up the account — its owner does — so a member's board
// opens unlocked; what each area shows them is decided by the server's entity grants, not by these flags.
function boardUnlocked(){ return explored() || setupComplete() || isDemoAccount() || STATE.role === 'member'; }

// ── Phase 3 dual-mode setup engine ─────────────────────────────────────────────
// Per-area "active" + per-area employee hire/skip. BOTH modes — manual (click an area → "Set up"
// panel → one-click activate) and TARS-assisted (chips that execute via window.FLSetup) — write
// the SAME account state (board_setup, above; TD-262), so the board is identical however setup is done. Progressive unlock: an
// area lights up the instant it's active, with NO data required up front (fill it in later).
const AREA_EMPLOYEE = {
  brief:    { name:'TARS',   role:'Company-wide',        avatar:'T', always:true },
  overview: { name:'TARS',   role:'Company-wide',        avatar:'T', always:true },
  market:   { name:'Scout',  role:'Market & Deals lead', avatar:'S' },
  portfolio:{ name:'Reed',   role:'Portfolio lead',      avatar:'R' },
  financial:{ name:'Margo',  role:'Financials lead',     avatar:'M' },
  build:    { name:'Jordan', role:'Operations lead',     avatar:'J' },
  legal:    { name:'Dean',   role:'Legal lead',          avatar:'D' },
  it:       { name:'Iris',   role:'IT & Marketing lead', avatar:'I' },
  admin:    { name:'Quinn',  role:'Admin lead',          avatar:'Q' }
};
// The server's key for each area's employee (fl-main src/routes/ai_actions.py _EMPLOYEE_KEYS: the ten AI employees).
// Coach (TARS's companion on Learn) and Casey (the tenant liaison on the switched-off Tenant Portal) have no area of
// their own; the Employees manager lists them beside the area leads.
const EMPLOYEE_KEY = { brief:'tars', overview:'tars', market:'scout', portfolio:'reed', financial:'margo',
                       build:'jordan', legal:'dean', it:'iris', admin:'quinn' };
const OTHER_EMPLOYEES = [
  { key:'coach', name:'Coach', role:'TARS’s companion on Learn & Coach', avatar:'C' },
  { key:'casey', name:'Casey', role:'Tenant liaison on the Tenant Portal', avatar:'C' }
];
// W3-INT: config/layers.json groups[i].employee ({key,name,role,avatar,always?}) is the source; the two constants above
// are the fallback (registry not loaded yet, or a malformed entry). Only one of the ten server keys is taken, and only
// plain words (no markup characters), so a bad registry line falls back instead of changing who answers.
const EMP_KEYS = ['tars','coach','scout','reed','margo','jordan','dean','iris','quinn','casey'];
function regGroup(g){ const gs = (STATE.registry && Array.isArray(STATE.registry.groups)) ? STATE.registry.groups : []; return gs.find(x => x && x.id === g) || null; }
function plainWord(v, max){ return typeof v === 'string' && v.length > 0 && v.length <= max && !/[<>"'`\\]/.test(v); }
function regEmployee(g){
  const r = regGroup(g), e = r && r.employee;
  if (!e || EMP_KEYS.indexOf(e.key) < 0 || !plainWord(e.name, 40) || !plainWord(e.role, 80) || !plainWord(e.avatar, 4)) return null;
  const out = { name:e.name, role:e.role, avatar:e.avatar };
  if (e.always === true) out.always = true;
  return out;
}
function areaEmployee(g){ return regEmployee(g) || AREA_EMPLOYEE[g] || null; }
function employeeKey(g){ return regEmployee(g) ? regGroup(g).employee.key : (EMPLOYEE_KEY[g] || null); }
// The account's AI employees as the server lists them (GET /api/ai/employees): key -> row ({hired, always_on,
// available, ...}). null = not read (signed out, not deployed, or not answered) — then the board's own flag stands.
let SERVER_EMP = null;
let empSeq = 0;
function loadEmployees(){
  if (!(boardSignedIn() && window.flQuinn && flQuinn.employees)) { SERVER_EMP = null; return Promise.resolve(null); }
  const seq = ++empSeq;
  return flQuinn.employees().then(r => {
    if (seq !== empSeq) return;
    const before = JSON.stringify(SERVER_EMP);
    if (r && r.ok && Array.isArray(r.data)){
      const m = Object.create(null);
      r.data.forEach(row => { if (row && typeof row.key === 'string') m[row.key] = row; });
      SERVER_EMP = m;
    } else SERVER_EMP = null;
    if (JSON.stringify(SERVER_EMP) !== before && STATE.registry) refreshBoard();
  }, () => {});
}
function serverEmployee(key){ return (SERVER_EMP && key && SERVER_EMP[key]) || null; }
function areaActive(g){ const a = boardNow().areas[g]; return !!(a && a.active); }
// 'hire' | 'skip' | null. Once the server's roster is read it alone decides "hired" (so the board and the Quinn tile
// never disagree): a lead it does not list, or lists as not hired, is never shown hired from the board's own flag (S-3).
// "skip" (do it by hand) is the board's own choice and has no server meaning. Before the roster is read (signed out, a
// local demo, or no answer) the board's own flag stands.
function areaHire(g){
  const a = boardNow().areas[g], own = (a && a.hire) || null;
  if (!SERVER_EMP) return own;
  const s = serverEmployee(employeeKey(g));
  if (s && s.hired) return 'hire';
  return own === 'hire' ? null : own;
}

// W3-10: who will really answer in a tile's "Ask …" chip. The registry names the area's lead on every tile; once the
// server's roster is read, an un-hired lead does not answer — TARS does, and the chip says so. A hired lead is an advisor
// that proposes and waits for a person's OK (L1). A lead the roster does not list, an always-on employee (TARS), or no
// roster read at all (signed out, a local demo, no answer) leaves the tile's own chip as it is. agents.js draws the chip
// from the copy this returns; the layer itself is never changed.
function leadKeyFor(l){
  const emp = l && l.employee;
  if (!emp || !SERVER_EMP) return null;
  const byName = String(emp.name || '').toLowerCase();
  if (SERVER_EMP[byName]) return byName;
  return employeeKey(l.group);
}
function chipLayer(l){
  const emp = l && l.employee;
  if (!emp || !SERVER_EMP) return l;
  const s = serverEmployee(leadKeyFor(l));
  if (!s || s.always_on) return l;
  const copy = Object.assign({}, l);
  copy.employee = s.hired
    ? Object.assign({}, emp, { role: (emp.role || 'Area lead') + ' · advisor, proposes only (you approve)' })
    : { name: 'TARS', avatar: 'T', role: 'Chief of staff — answering for ' + (emp.name || 'this area’s lead') + ' (not hired)' };
  return copy;
}

function refreshBoard(){ if (typeof renderChrome==='function') renderChrome(); if (typeof renderHome==='function') renderHome(); }
function activateArea(g){ return setBoard(b => { boardArea(b, g).active = true; }); }
function setAreaActive(g, on){ return setBoard(b => { boardArea(b, g).active = !!on; }); }
function completeSetup(){ return setBoard(b => { b.setup_complete = true; }); }

// The server's refusal of a hire, said plainly: its own words when it gave them.
function hireRefusalWords(r, name){
  const st = r ? r.status : 0;
  const said = r && r.data && typeof r.data.detail === 'string' ? r.data.detail : '';
  if (!st) return name+' wasn’t changed — the server couldn’t be reached. Nothing was saved.';
  if (st === 401) return name+' wasn’t changed — your session ended. Sign in again; nothing was saved.';
  return name+' wasn’t changed — the server said: “'+(said || ('HTTP '+st))+'”.';
}
// Hire or skip an employee by its server key. Signed in, the server's hire route is asked first (owner-only there; the
// ten keys of _EMPLOYEE_KEYS) and a refusal changes nothing. Hiring writes the hire flag only — nothing is billed
// (billing for employees is not turned on). Resolves to { ok, msg } for the screen to say.
async function hireEmployee(key, hired, name){
  const off = offlineRefusal();
  if (off) return { ok:false, offline:true, msg: off };
  if (!boardSignedIn()) return { ok:false, local:true, msg: 'Sign in to hire '+name+' — hiring is recorded on your account.' };
  if (!(window.flQuinn && flQuinn.hire)) return { ok:false, msg: name+' wasn’t changed — the hiring service isn’t loaded on this page.' };
  let r = null;
  try { r = await flQuinn.hire(key, !!hired); } catch(e){ r = null; }
  if (!r || !r.ok) return { ok:false, refused:true, status: r ? r.status : 0, msg: hireRefusalWords(r, name) };
  if (SERVER_EMP && SERVER_EMP[key]) SERVER_EMP[key] = Object.assign({}, SERVER_EMP[key], { hired: !!hired });
  loadEmployees();
  return { ok:true, msg: hired ? name+' is hired on your account. Nothing is billed — billing for employees isn’t turned on.'
                               : name+' is not hired on your account.' };
}
// An area's hire/skip (val 'hire' | 'skip' | null). Signed in, hiring asks the server first and a refusal changes
// nothing. 'skip' (doing it by hand) and clearing are the board's own choices: the server is asked to UN-hire only when
// its roster lists the lead as hired (then a refusal changes nothing, or the board and the server would disagree). With
// no roster read, the server is asked; its 404 ("no such AI employee": a server that does not have this lead yet) means
// there is nothing to un-hire, and the choice is recorded with that said plainly (C-4). A local demo keeps the choice on
// this browser only, and says so.
async function hireArea(g, val){
  const off = offlineRefusal();
  if (off) return { ok:false, offline:true, msg: off };
  const emp = areaEmployee(g), key = employeeKey(g), name = emp ? emp.name : 'This employee';
  let said = '', serverDid = false;
  if (key && boardSignedIn()){
    const se = serverEmployee(key);
    const ask = val === 'hire' || !SERVER_EMP || !!(se && se.hired);
    if (ask){
      const r = await hireEmployee(key, val === 'hire', name);
      const unknownHere = val !== 'hire' && !SERVER_EMP && r.refused && r.status === 404;
      if (!r.ok && !unknownHere) return r;
      serverDid = !!r.ok;
      said = r.ok ? r.msg
        : (val === 'skip' ? name+' skipped — these tiles work by hand. ' : '')+
          'The server doesn’t have '+name+' yet, so there was nothing to un-hire there.';
    }
  }
  const s = await setBoard(b => { boardArea(b, g).hire = val || null; });
  if (s.offline) return s;
  if (!s.ok) return { ok: serverDid, local:true, msg: (serverDid ? said+' Your board’s note of it: ' : '')+s.msg };
  return { ok:true, msg: said || (val === 'skip' ? name+' skipped — these tiles work by hand.' : '') };
}

// Files gathered setup info into Administration → Document Navigator (the canonical record).
// These are NAME-ONLY reference notes (no file bytes). Real-Data Foundation Part B/C: for a
// signed-in user they persist to the server 'docnav_notes' tile-state ledger (survives browsers
// and cache clears, admin-visible); the fl_documents_overlay_v1 localStorage write remains as
// the offline cache + signed-out fallback. Real FILES go through FLDocDrop -> /api/documents.
function fileToDocNav(name, folder, sourceTile){
  var entry = { name:name, folder:folder||'entity', source_tile:sourceTile||'document-navigator',
                added:(new Date()).toISOString().slice(0,10) };
  try {
    // TD-264: the browser copy is keyed by account through FLState (plain key copies are migrated
    // once and then deleted unread), so the write must go through the same helper.
    var ov = (window.FLState && FLState.local) ? (FLState.local('fl_documents_overlay_v1') || {added:[]})
           : JSON.parse(localStorage.getItem('fl_documents_overlay_v1')||'{"added":[]}');
    if (!ov.added) ov.added = [];
    ov.added.push(entry);
    if (window.FLState && FLState.setLocal) FLState.setLocal('fl_documents_overlay_v1', ov);
    else localStorage.setItem('fl_documents_overlay_v1', JSON.stringify(ov));
  } catch(e){}
  try {
    if (window.FLState && window.flApi && flApi.authed()){
      FLState.load('docnav_notes', 'fl_documents_overlay_v1').then(function(r){
        var v = r.value || {added:[]};
        if (!v.added) v.added = [];
        var dup = v.added.some(function(d){ return d.name===entry.name && d.folder===entry.folder &&
                                                   d.source_tile===entry.source_tile && d.added===entry.added; });
        if (!dup) v.added.push(entry);
        FLState.save('docnav_notes', 'fl_documents_overlay_v1', v);
      });
    }
  } catch(e){}
}

// Restart: the account's board_setup goes back to a fresh first run (the server copy is overwritten with the empty
// state, so another browser sees the restart too) and the old browser keys go with it. Employees hired on the server
// stay hired — that is changed in Employees, where the server is asked.
function restartSetup(){
  const off = offlineRefusal();
  if (off){ setSetupMsg(off); return Promise.resolve({ ok:false, offline:true, msg: off }); }
  if (!window.confirm('Restart setup? This resets which areas are switched on and the first-run walkthrough. Employees you hired stay hired (change them in Employees). Your saved records, entities, and documents are NOT deleted.')) return Promise.resolve({ ok:false, cancelled:true });
  clearLegacyBoardKeys();
  return setBoard(b => { b.areas = {}; b.explored = false; b.setup_complete = false; }).then(r => {
    if (!r.ok && boardSignedIn()){ setSetupMsg(r.msg); return r; }   // the account did not take it: said, the panel stays
    closeSetupModal();
    if (window.Agents && Agents.openSetup) Agents.openSetup();
    return r;
  });
}
// The open setup modal's status line (role=status), if one is showing.
function setSetupMsg(text){ const m = $('setup-msg'); if (m) m.textContent = text || ''; }

function bindSetupClicks(){
  document.querySelectorAll('[data-setup-area]').forEach(function(el){
    if (el.__setupBound) return; el.__setupBound = true;
    el.addEventListener('click', function(e){ e.preventDefault(); e.stopPropagation(); openAreaSetup(el.getAttribute('data-setup-area')); });
  });
}

// ── setup modal (manual mode + Employees manager) ──
// W6-09: the modal is a real dialog (shared/fl-dialog.js), labelled by its title (#setup-modal-title). A repaint while
// it is open (Saving… then the answer) replaces the card only and puts focus back on the control just pressed, found
// again in the new card by its data-* key, so focus never falls to the page behind; else on the ✕.
var SETUP_KEYS = ['data-act', 'data-hire', 'data-skip', 'data-hirekey', 'data-skipkey'];
function setupKeyOf(b){
  for (var i = 0; i < SETUP_KEYS.length; i++){ var v = b.getAttribute(SETUP_KEYS[i]); if (v !== null) return { k: SETUP_KEYS[i], v: v }; }
  return null;
}
function setupFocusTarget(m){
  var card = $('setup-modal-card'), key = m.__lastPressed, hit = null;
  if (card && key){
    card.querySelectorAll('['+key.k+']').forEach(function(b){ if (!hit && b.getAttribute(key.k) === key.v) hit = b; });
  }
  return hit || (card && card.querySelector('.setup-x'));
}
function openSetupDialog(m){
  if (!window.FLDialog) return;
  FLDialog.open(m, { labelledBy:'setup-modal-title', initialFocus: setupFocusTarget(m), onClose: closeSetupModal });
}
function showSetupModal(html){
  var m = $('setup-modal');
  if (!m){
    m = document.createElement('div'); m.id='setup-modal'; m.className='setup-modal';
    m.innerHTML='<div class="setup-modal-card" id="setup-modal-card"></div>';
    document.body.appendChild(m);
    m.addEventListener('click', function(e){ if (e.target===m) closeSetupModal(); });
    // the control a person pressed, remembered by its key, so a repaint gives focus back to the same control
    m.addEventListener('click', function(e){
      var b = e.target && e.target.closest ? e.target.closest('button') : null;
      var k = b && m.contains(b) ? setupKeyOf(b) : null;
      if (k) m.__lastPressed = k;
    });
  }
  var wasOpen = m.classList.contains('on');
  if (!wasOpen) m.__lastPressed = null;
  $('setup-modal-card').innerHTML = html;
  m.classList.add('on'); document.body.style.overflow='hidden';
  openSetupDialog(m);   // the first time: a dialog; a repaint: focus back on the control pressed (or the ✕)
}
function closeSetupModal(){
  var m=$('setup-modal'); if(m){ m.classList.remove('on'); m.__lastPressed = null; } document.body.style.overflow='';
  if (m && window.FLDialog) FLDialog.close(m);
}

// Manual "Set up [area]" panel: explains the area, hire/skip its employee, one-click activate.
function openAreaSetup(groupId){
  var grp = (STATE.registry.groups||[]).filter(function(g){ return g.id===groupId; })[0];
  if (!grp) return;
  var ls = layersInGroup(groupId);
  var emp = areaEmployee(groupId);
  var busy = false;
  function paint(msg){
    var active = areaActive(groupId), h = areaHire(groupId);
    var tiles = ls.map(function(l){ return '<span class="setup-tile-chip"><span aria-hidden="true">'+esc(l.icon||'▫')+'</span> '+esc(l.title)+'</span>'; }).join('') || '<span class="small muted">tiles coming</span>';
    var empBlock = '';
    if (emp && !emp.always){
      empBlock = '<div class="setup-sec"><div class="setup-sec-h">'+esc(emp.name)+' — '+esc(emp.role)+'</div>'+
        '<div class="small muted">Your optional AI employee for this area. Hiring records '+esc(emp.name)+' as hired on your account; skip and these tiles work fully by hand. Change anytime. Nothing is billed — billing for employees isn’t turned on.</div>'+
        '<div class="setup-btns">'+
          '<button type="button" class="btn'+(h==='hire'?' primary':'')+'" data-act="hire">'+(h==='hire'?'✓ '+esc(emp.name)+' hired':'<span aria-hidden="true">🤝</span> Hire '+esc(emp.name))+'</button>'+
          '<button type="button" class="btn'+(h==='skip'?' primary':'')+'" data-act="skip">'+(h==='skip'?'✓ Manual':'Skip — do it manually')+'</button>'+
        '</div></div>';
    } else if (emp && emp.always){
      empBlock = '<div class="setup-sec"><div class="small muted"><b>'+esc(emp.name)+'</b> runs this area company-wide — always on, nothing to hire.</div></div>';
    }
    // The panel is titled "Set up <area>", and a person told to "set up Legal" looked for a control saying that.
    // The title is not one. So the control that does it carries the title's words, comes FIRST (before the
    // optional employee, which is not what setting up means), and the panel's last control is its way out.
    var actBlock = '<div class="setup-sec">'+
      (active
        ? '<div class="ok" style="font-weight:800">✓ This area is live on your board.</div><div class="small muted">Fill in its data anytime — nothing is required up front.</div>'
        : '<div class="small muted">Turning it on adds this area to your board now. <b>Data is optional</b> — add it later from the tiles or with TARS.</div>')+
      '<div class="setup-btns">'+
        (active ? '<button type="button" class="btn" data-act="off">Turn back off</button>'
                : '<button type="button" class="btn primary" data-act="on">⚡ Set up '+esc(grp.label||groupId)+' — turn it on</button>')+
      '</div></div>';
    var footBlock = '<div class="setup-sec"><div class="small muted" id="setup-msg" role="status">'+esc(msg||'')+'</div><div class="setup-btns">'+
      '<button type="button" class="btn'+(active?' primary':'')+'" data-act="close">Done</button></div></div>';
    showSetupModal(
      '<div class="setup-modal-top"><span class="setup-modal-title" id="setup-modal-title">Set up '+esc(grp.label||groupId)+'</span>'+
        '<button type="button" class="setup-x" data-act="close" aria-label="Close">✕</button></div>'+
      '<div class="small muted" style="margin:2px 0 6px">What’s inside this area:</div>'+
      '<div class="setup-tiles">'+tiles+'</div>'+ actBlock + empBlock + footBlock);
    var card = $('setup-modal-card');
    card.querySelectorAll('[data-act]').forEach(function(b){
      b.onclick = function(){
        var a = b.getAttribute('data-act');
        if (a==='close'){ closeSetupModal(); return; }
        if (busy) return;
        var job = a==='on' ? setAreaActive(groupId, true)
                : a==='off' ? setAreaActive(groupId, false)
                : a==='hire' ? hireArea(groupId, h==='hire'?null:'hire')
                : a==='skip' ? hireArea(groupId, h==='skip'?null:'skip') : null;
        if (!job) return;
        busy = true; b.disabled = true; setSetupMsg('Saving…');
        job.then(function(r){ busy = false; paint(r && r.msg ? r.msg : ''); },
                 function(){ busy = false; paint('Nothing was saved — something went wrong. Try again.'); });
      };
    });
  }
  paint();
}

// Central Employees manager (Administration) — hire/skip any area's employee anytime + Restart setup.
// Every one of the ten AI employees has a row: the seven area leads (hire/skip per area, as in each area's panel),
// TARS (always on), Coach and Casey (hired by their server key). A hire or a skip asks the server's hire route when
// signed in, and a refusal is said in the server's own words with nothing changed.
function openEmployeesManager(){
  var groups = STATE.registry.groups || [];
  var busy = false;
  function empRow(av, name, sub, detail, hireAttr, skipAttr, h, alwaysOn){
    return '<div class="emp-row"><div class="emp-row-l"><span class="empav" aria-hidden="true">'+esc(av)+'</span>'+
      '<div><div class="emp-row-nm">'+esc(name)+(sub ? ' <span class="small muted">· '+esc(sub)+'</span>' : '')+'</div>'+
      '<div class="small muted">'+esc(detail)+'</div></div></div>'+
      '<div class="emp-row-r">'+(alwaysOn ? '<span class="small muted">Always on</span>' :
        '<button type="button" class="btn sm'+(h==='hire'?' primary':'')+'" '+hireAttr+'>'+(h==='hire'?'✓ Hired':'Hire')+'</button>'+
        '<button type="button" class="btn sm'+(h==='skip'?' primary':'')+'" '+skipAttr+'>'+(h==='skip'?'✓ Manual':'Skip')+'</button>')+
      '</div></div>';
  }
  function paint(msg){
    var rows = groups.filter(function(g){ var e=areaEmployee(g.id); return e && !e.always && layersInGroup(g.id).length; })
      .map(function(g){
        var e=areaEmployee(g.id), h=areaHire(g.id), active=areaActive(g.id);
        return empRow(e.avatar, e.name, g.label, e.role+(active?' · area live':''),
          'data-hire="'+esc(g.id)+'"', 'data-skip="'+esc(g.id)+'"', h, false);
      }).join('');
    rows += OTHER_EMPLOYEES.map(function(o){
      var s = serverEmployee(o.key);
      var h = s ? (s.hired ? 'hire' : null) : null;
      var detail = o.role + (s && s.available === false ? ' · not available on this account' : '');
      return empRow(o.avatar, o.name, '', detail, 'data-hirekey="'+esc(o.key)+'"', 'data-skipkey="'+esc(o.key)+'"', h, !!(s && s.always_on));
    }).join('');
    showSetupModal(
      '<div class="setup-modal-top"><span class="setup-modal-title" id="setup-modal-title"><span aria-hidden="true">👔</span> Employees</span>'+
        '<button type="button" class="setup-x" data-act="close" aria-label="Close">✕</button></div>'+
      '<div class="small muted" style="margin-bottom:10px">Each area has one optional AI employee. <b>Hire</b> records it as hired on your account; <b>skip</b> and the tiles work by hand. Change anytime — independent of setup. Nothing is billed — billing for employees isn’t turned on.</div>'+
      '<div class="emp-list">'+rows+'</div>'+
      '<div class="emp-row" style="border:0;padding-top:8px"><span class="small muted">TARS runs your overview &amp; daily brief company-wide — always on.</span></div>'+
      '<div class="small muted" id="setup-msg" role="status" style="margin-top:8px">'+esc(msg||'')+'</div>'+
      '<div class="setup-btns" style="margin-top:12px;border-top:1px solid var(--ln,#26263a);padding-top:12px">'+
        '<button type="button" class="btn" data-act="restart">↻ Restart setup</button>'+
        '<button type="button" class="btn primary" data-act="close">Done</button>'+
      '</div>');
    var card=$('setup-modal-card');
    function run(btn, job){
      if (busy) return;
      busy = true; btn.disabled = true; setSetupMsg('Saving…');
      job().then(function(r){ busy = false; paint(r && r.msg ? r.msg : ''); },
                 function(){ busy = false; paint('Nothing was saved — something went wrong. Try again.'); });
    }
    card.querySelectorAll('[data-hire]').forEach(function(b){ b.onclick=function(){ var g=b.getAttribute('data-hire'); run(b, function(){ return hireArea(g, areaHire(g)==='hire'?null:'hire'); }); }; });
    card.querySelectorAll('[data-skip]').forEach(function(b){ b.onclick=function(){ var g=b.getAttribute('data-skip'); run(b, function(){ return hireArea(g, areaHire(g)==='skip'?null:'skip'); }); }; });
    OTHER_EMPLOYEES.forEach(function(o){
      var hb = card.querySelector('[data-hirekey="'+o.key+'"]'), sb = card.querySelector('[data-skipkey="'+o.key+'"]');
      var s = serverEmployee(o.key), hired = !!(s && s.hired);
      if (hb) hb.onclick = function(){ run(hb, function(){ return hireEmployee(o.key, !hired, o.name); }); };
      if (sb) sb.onclick = function(){ run(sb, function(){ return hireEmployee(o.key, false, o.name); }); };
    });
    var rb=card.querySelector('[data-act=restart]'); if(rb) rb.onclick=function(){ if (!busy) restartSetup(); };
    card.querySelectorAll('[data-act=close]').forEach(function(b){ b.onclick=closeSetupModal; });
  }
  paint();
  loadEmployees().then(function(){ if ($('setup-modal') && $('setup-modal').classList.contains('on') && !busy) paint(); });
}

/* ════════════════════════════════════════════════════════════════
   MEMBER HOME, FIELD HOME, APPROVAL BADGE (W3-10)
   ════════════════════════════════════════════════════════════════ */
// ── the member home: "Your access" ──
// A member (server role 'user') keeps every lasso — the server shows each tile only the rows of the companies granted —
// and sees above them which companies those are, read from GET /api/team/me. Nothing here says who may create or change
// anything: that is the server's to decide on each request.
let teamMeSeq = 0;
STATE.teamMe = null;     // { status:'pending'|'ok'|'signed_out'|'refused'|'down'|'not_loaded', data? }
function loadTeamMe(){
  if (STATE.role !== 'member'){ STATE.teamMe = null; return Promise.resolve(null); }
  const seq = ++teamMeSeq;
  const land = (t) => {
    if (seq !== teamMeSeq) return;
    const before = JSON.stringify(STATE.teamMe);
    STATE.teamMe = t;
    if (JSON.stringify(t) !== before && STATE.registry && $('home') && STATE.role === 'member') renderHome();
  };
  if (!boardSignedIn()){ land({ status:'signed_out' }); return Promise.resolve(null); }
  if (!(window.flTeam && flTeam.me)){ land({ status:'not_loaded' }); return Promise.resolve(null); }
  if (!STATE.teamMe || STATE.teamMe.status !== 'ok') STATE.teamMe = { status:'pending' };
  return new Promise(res => res(flTeam.me())).then(r => r, () => ({ ok:false, status:0, data:null })).then(r => {
    const st = r ? r.status : 0;
    land(r && r.ok && r.data && typeof r.data === 'object' ? { status:'ok', data:r.data }
      : (!st && !boardSignedIn()) || st === 401 ? { status:'signed_out' }
      : st === 403 ? { status:'refused' } : { status:'down' });
    return r;
  });
}
const TEAM_ME_WORDS = {
  pending: 'Checking which companies you can see…',
  signed_out: 'Sign in to see which companies you can see.',
  refused: 'Your company list isn’t shared with this sign-in. Ask the owner of this account.',
  down: 'Couldn’t read which companies you can see just now. Reload this page to try again.',
  not_loaded: 'Your company list can’t be read on this page.'
};
function memberAccessStrip(){
  if (STATE.role !== 'member') return '';
  const t = STATE.teamMe || { status:'pending' };
  let body = '';
  if (t.status === 'ok'){
    const ents = Array.isArray(t.data.entities) ? t.data.entities.filter(e => e && (e.code || e.name)) : [];
    if (!ents.length){
      const w = accessWords({ kind:'none' });
      body = STATE.accessKind === 'none' ? '' : '<div class="note">'+esc(w.head)+' '+esc(w.body)+'</div>';
    } else {
      body = '<ul class="acc-list" style="margin:4px 0 6px;padding-left:18px">'+ents.map(e =>
        '<li class="acc-ent" data-code="'+esc(e.code || '')+'"><b>'+esc(e.name || e.code)+'</b> — '+
        (e.level === 'edit' ? 'view and edit' : 'view')+(e.active === false ? ' · company marked inactive' : '')+'</li>').join('')+'</ul>'+
        '<div class="note">Figures show only for these companies — the owner manages access.</div>';
    }
  } else {
    body = '<div class="note acc-words">'+esc(TEAM_ME_WORDS[t.status] || TEAM_ME_WORDS.down)+'</div>';
  }
  return '<section class="member-access" id="member-access" style="border:1.5px solid var(--line,#2a3446);border-radius:12px;padding:12px 16px;margin-bottom:14px">'+
    '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><span style="font-size:14px;font-weight:800">Your access</span>'+
    '<button type="button" class="btn sm" id="board-view-field" style="margin-left:auto">Switch to field view</button></div>'+
    body+'</section>';
}

// ── the field home ──
// For the local demo's Field role, and for a member whose own view choice ('board_view', saved per person) says field.
// The view choice is a display preference and never a permission (TD-101): the server decides every read.
const VIEW_KEY = 'board_view', VIEW_LS = 'fl_board_view_v1';
let VIEW;                 // undefined = not read yet (then this person's browser copy); null = nothing saved
let viewSeq = 0;
function viewClean(v){ return v && typeof v === 'object' && v.v === 1 && (v.mode === 'field' || v.mode === 'full') ? { v:1, mode:v.mode } : null; }
function boardViewMode(){
  let v = VIEW;
  if (v === undefined){ try { v = viewClean(window.FLState && FLState.local ? FLState.local(VIEW_LS) : null); } catch(e){ v = null; } }
  return v ? v.mode : 'full';
}
function fieldHomeOn(){ return STATE.role === 'field' || (STATE.role === 'member' && boardViewMode() === 'field'); }
function loadBoardView(){
  if (!(window.FLState && FLState.load)) return Promise.resolve(null);
  const seq = ++viewSeq;
  return FLState.load(VIEW_KEY, VIEW_LS).then(r => {
    if (seq !== viewSeq || !r) return r;
    const before = fieldHomeOn();
    VIEW = (r.source === 'server' || r.source === 'local') ? viewClean(r.value) : null;
    if (fieldHomeOn() !== before && STATE.registry && $('home')) refreshBoard();
    return r;
  }).catch(() => null);
}
function setBoardView(mode){
  ++viewSeq;                                         // a read asked before this choice never lands over it
  VIEW = { v:1, mode: mode === 'field' ? 'field' : 'full' };
  if (fieldHomeOn()) STATE.fieldAsked = false;       // read the field sections afresh on the way in
  refreshBoard();
  if (!fieldHomeOn()) fetchAll({ keepCards:true });
  if (!(window.FLState && FLState.saveNow)) return Promise.resolve({ ok:false });
  return FLState.saveNow(VIEW_KEY, VIEW_LS, VIEW).catch(() => ({ ok:false }));
}

const FIELD_SECTIONS = {
  wo:    { title:'Open work orders',     tile:'maintenance', noun:'work orders',   empty:'No open work orders.' },
  punch: { title:'Open punch tasks',     tile:'punch-list',  noun:'punch tasks',   empty:'Nothing open on the punch list.' },
  cal:   { title:'Today’s appointments', tile:'calendar',    noun:'appointments',  empty:'Nothing on the calendar today.' },
  tt:    { title:'Text TARS',            tile:null,          noun:'Text-TARS line', empty:'' }
};
const WO_OPEN = { open:'open', in_progress:'in progress', awaiting_vendor:'waiting on a vendor' };   // src/models/work_order.py:26
const FIELD_ROWS_MAX = 8;
STATE.field = { wo:{ status:'pending' }, punch:{ status:'pending' }, cal:{ status:'pending' }, tt:{ status:'pending' } };
STATE.fieldAsked = false;
let fieldSeq = 0;
function fieldAnswer(r){
  if (r && r.ok) return { status:'ok', data:r.data };
  const st = r ? r.status : 0;
  const detail = r && r.data && typeof r.data.detail === 'string' ? r.data.detail : '';
  if ((!st && !boardSignedIn()) || st === 401) return { status:'signed_out' };
  if (st === 403) return { status:'refused' };
  if (st === 503 && /database update|not been applied|needs_update/i.test(detail)) return { status:'not_set_up' };
  if (st === 404) return { status:'missing' };
  return { status:'down' };
}
function loadFieldHome(){
  const seq = ++fieldSeq;
  STATE.fieldAsked = true;
  const today = isoDay();
  const reads = {
    wo:    () => (window.flWorkOrders && flWorkOrders.listX) ? flWorkOrders.listX() : null,
    punch: () => (window.flPunchTasks && flPunchTasks.list) ? flPunchTasks.list({ status:'open' }) : null,
    cal:   () => (window.flCalendar && flCalendar.events) ? flCalendar.events() : null,
    tt:    () => (window.flConnections && flConnections.status) ? flConnections.status() : null
  };
  Object.keys(reads).forEach(k => {
    if (!boardSignedIn()){ STATE.field[k] = { status:'signed_out' }; return; }
    let p = null;
    try { p = reads[k](); } catch(e){ p = null; }
    if (!p){ STATE.field[k] = { status:'not_loaded' }; return; }
    if (!STATE.field[k] || STATE.field[k].status !== 'ok') STATE.field[k] = { status:'pending' };
    Promise.resolve(p).then(r => r, () => ({ ok:false, status:0, data:null })).then(r => {
      if (seq !== fieldSeq) return;                  // an older read never lands over a newer one
      STATE.field[k] = fieldAnswer(r);
      STATE.field[k].today = today;
      paintFieldSection(k);
    });
  });
  ['wo', 'punch', 'cal', 'tt'].forEach(paintFieldSection);
}
function fieldWords(k, status){
  const n = FIELD_SECTIONS[k].noun;
  if (status === 'pending') return 'Checking…';
  if (status === 'signed_out') return 'Sign in to see your ' + n + '.';
  if (status === 'refused') return 'Your ' + n + (k === 'tt' ? ' isn’t' : ' aren’t') + ' shared with this sign-in.';
  if (status === 'not_set_up') return 'Your ' + n + ' need' + (k === 'tt' ? 's' : '') + ' a database update that hasn’t been applied yet.';
  if (status === 'missing') return 'Your ' + n + (k === 'tt' ? ' isn’t' : ' aren’t') + ' available on this server yet.';
  if (status === 'not_loaded') return 'Your ' + n + ' can’t be read on this page.';
  return 'Couldn’t read your ' + n + ' just now.';
}
function woSummary(w){
  const d = (w && w.details && typeof w.details === 'object') ? w.details : {};
  const s = typeof d.summary === 'string' && d.summary.trim() ? d.summary : (typeof d.issue === 'string' && d.issue.trim() ? d.issue : '');
  return s || '(no summary)';
}
function localDay(iso){
  if (typeof iso !== 'string') return null;
  const d = new Date(iso);
  return isNaN(d.getTime()) ? null : isoDay(d);
}
function fieldRows(k, data, today){
  const rows = Array.isArray(data) ? data : [];
  if (k === 'wo'){
    return rows.filter(w => w && WO_OPEN[w.status]).map(w => ({ t: woSummary(w),
      s: [WO_OPEN[w.status], w.priority ? w.priority + ' priority' : '', dayOf(w.due || w.due_date) ? 'due ' + niceDay(w.due || w.due_date) : ''].filter(Boolean).join(' · ') }));   // WorkOrder's field is `due`
  }
  if (k === 'punch'){
    const open = rows.filter(t => t && t.status !== 'done');
    const sorted = (window.flPunchTasks && flPunchTasks.group) ? flPunchTasks.group(open, today).open : open;
    return sorted.map(t => ({ t: (typeof t.title === 'string' && t.title) || '(no title)',
      s: [dayOf(t.due_date) ? (dayOf(t.due_date) < today ? 'overdue · was due ' : 'due ') + niceDay(t.due_date) : '', t.priority ? t.priority + ' priority' : ''].filter(Boolean).join(' · '),
      warn: !!(dayOf(t.due_date) && dayOf(t.due_date) < today) }));
  }
  if (k === 'cal'){
    return rows.filter(e => e && !e.cancelled && localDay(e.start_at) === today)
      .sort((a, b) => String(a.start_at).localeCompare(String(b.start_at)))
      .map(e => { const d = new Date(e.start_at);
        return { t: (typeof e.summary === 'string' && e.summary) || 'An appointment with no title',
          s: [d.toLocaleTimeString('en-US', { hour:'numeric', minute:'2-digit' }), typeof e.location === 'string' ? e.location : ''].filter(Boolean).join(' · ') }; });
  }
  return [];
}
// The Text-TARS card only says whether the account's line is on (GET /api/connections/status). It sends nothing.
function textTarsWords(d){
  const t = d && d.text_tars;
  if (!t || t.available === false) return 'Whether your account’s Text-TARS line is on can’t be checked for this sign-in.';
  if (!t.entitled) return 'Text TARS isn’t on your account’s plan, so the line is off.';
  if (!t.configured) return 'Text TARS is on your account’s plan, but its number isn’t set up yet, so the line is off.';
  return 'Your account’s Text-TARS line is on. Text it from your phone.';
}
function fieldSectionInner(k){
  const sec = FIELD_SECTIONS[k], st = STATE.field[k] || { status:'pending' };
  let body;
  if (st.status !== 'ok') body = '<div class="note field-words" data-state="'+esc(st.status)+'">'+esc(fieldWords(k, st.status))+'</div>';
  else if (k === 'tt') body = '<div class="note field-words" data-state="ok">'+esc(textTarsWords(st.data))+'</div><div class="small muted">Nothing is sent from this card.</div>';
  else {
    const rows = fieldRows(k, st.data, st.today || isoDay());
    if (!rows.length) body = '<div class="note field-words" data-state="empty">'+esc(sec.empty)+'</div>';
    else body = rows.slice(0, FIELD_ROWS_MAX).map(r => '<button type="button" class="field-row" data-field-open="'+esc(sec.tile)+'" style="display:block;width:100%;text-align:left;margin:4px 0;padding:8px 10px;border-radius:8px;border:1px solid var(--line,#2a3446);background:var(--surf2,#1a1d27);color:inherit;font:inherit;cursor:pointer">'+
      '<div style="font-weight:700">'+esc(r.t)+'</div>'+(r.s ? '<div class="small" style="'+(r.warn ? 'color:var(--red,#f87171)' : 'color:var(--mut,#9aa3b2)')+'">'+esc(r.s)+'</div>' : '')+'</button>').join('')+
      (rows.length > FIELD_ROWS_MAX ? '<button type="button" class="field-more" data-field-open="'+esc(sec.tile)+'">and '+(rows.length - FIELD_ROWS_MAX)+' more — open the tile</button>' : '');
  }
  const open = sec.tile ? '<button type="button" class="btn sm" data-field-open="'+esc(sec.tile)+'" style="margin-left:auto">Open</button>' : '';
  return '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px"><span style="font-size:14px;font-weight:800">'+esc(sec.title)+'</span>'+open+'</div>'+body;
}
function paintFieldSection(k){ const el = $('field-' + k); if (el) el.innerHTML = fieldSectionInner(k); }
function renderFieldHome(){
  const back = STATE.role === 'member'
    ? '<div style="display:flex;justify-content:flex-end;margin-bottom:8px"><button type="button" class="btn sm" id="board-view-full">Full board</button></div>' : '';
  const sty = 'border:1.5px solid var(--line,#2a3446);border-radius:12px;padding:12px 16px;margin-bottom:12px';
  $('home').innerHTML = '<div class="field-home" id="field-home">'+back+
    '<div class="mkt-intro">Today’s work — tap a row to open it.</div>'+
    ['wo', 'punch', 'cal', 'tt'].map(k => '<section class="field-sec'+(k === 'tt' ? ' field-tt' : '')+'" id="field-'+k+'" data-field="'+k+'" style="'+sty+'">'+fieldSectionInner(k)+'</section>').join('')+
    '</div>';
  if (!STATE.fieldAsked) loadFieldHome();
  paintShell();
}
document.addEventListener('click', e => {
  const t = e.target && e.target.closest ? e.target : null;
  if (!t) return;
  const open = t.closest('[data-field-open]');
  if (open){ e.preventDefault(); openLayer(open.getAttribute('data-field-open')); return; }
  if (t.closest('#board-view-field')){ e.preventDefault(); setBoardView('field'); return; }
  if (t.closest('#board-view-full')){ e.preventDefault(); setBoardView('full'); }
});

// ── the approval badge (W3-08's inbox) ──
// The count only: the server decides whose drafts a person sees (an owner the account's queue, anyone else their own,
// ai_actions.py list_pending), so the badge never says who may approve. Hidden at 0, signed out, or when the inbox's
// script is not on the page; a refused or failed read shows no number rather than an old one.
let apprSeq = 0;
STATE.approvals = { total:0, by_employee:{} };
function readApprovals(){
  const A = window.flApprovals;
  if (typeof A.summary === 'function') return Promise.resolve(A.summary());
  if (typeof A.load === 'function') return Promise.resolve(A.load()).then(r => {
    const good = !!(r && (r.state === 'ok' || r.state === 'partial'));
    const c = (r && r.counts) || {};
    return { ok: good, partial: !!(r && r.state === 'partial'), status: good ? 200 : 0, total: good ? c.total : 0, ai: c.ai, calendar: c.calendar, by_employee: good ? c.byEmployee : {} };
  });
  if (typeof A.count === 'function') return Promise.resolve(A.count()).then(r => {
    const good = !!(r && (r.state === 'ok' || r.state === 'partial'));
    return { ok: good, partial: !!(r && r.state === 'partial'), status: good ? 200 : 0, total: good ? r.total : 0, by_employee: {} };
  });
  return Promise.resolve({ ok:false, status:0, total:0, by_employee:{} });
}
function loadApprovals(){
  const seq = ++apprSeq;
  if (!(window.flApprovals && boardSignedIn())){ STATE.approvals = { total:0, by_employee:{} }; paintApprovals(); return Promise.resolve(null); }
  return readApprovals().then(r => r, () => null).then(r => {
    if (seq !== apprSeq) return null;
    const good = !!(r && r.ok);
    const total = good && cNum(r.total) && r.total > 0 ? Math.floor(r.total) : 0;
    const by = {};
    if (good && r.by_employee && typeof r.by_employee === 'object')
      Object.keys(r.by_employee).forEach(k => { const n = r.by_employee[k]; if (/^[a-z]{2,12}$/.test(k) && cNum(n) && n > 0) by[k] = Math.floor(n); });
    // one of the two queues could not be read: the number is a floor, and the badge says so ('N+')
    STATE.approvals = { total: total, by_employee: by, partial: good && r.partial === true };
    paintApprovals();
    return r;
  });
}
function approvalsShown(){ return !!window.flApprovals && boardSignedIn() && STATE.approvals.total > 0; }
function paintApprovals(){
  const show = approvalsShown(), a = STATE.approvals, plus = a.partial ? '+' : '';
  const b = $('approvals-btn');
  if (b){
    b.hidden = !show; b.style.display = show ? '' : 'none';
    b.textContent = show ? a.total + plus + ' to review' : '';
    b.setAttribute('aria-label', !show ? 'Approval inbox' : a.partial
      ? 'At least ' + a.total + ' AI proposals waiting for review; some drafts could not be read just now — open the approval inbox'
      : a.total + ' AI proposals waiting for review — open the approval inbox');
  }
  const tb = $('appr-tile-employees');
  if (tb){ tb.textContent = show ? a.total + plus + ' to review' : ''; tb.style.display = show ? '' : 'none'; }
  document.querySelectorAll('[data-appr-emp]').forEach(el => {
    const n = show ? (a.by_employee[el.getAttribute('data-appr-emp')] || 0) : 0;
    el.textContent = n ? n + plus + ' to review' : '';
    el.style.display = n ? '' : 'none';
  });
}
function openApprovals(){
  const A = window.flApprovals;
  if (A && typeof A.open === 'function'){ try { A.open(); } catch(e){} return; }
  openLayer('employees', { hash:'#approvals' });
}

/* ── entitlement: the server's answer (W5-04; the registry flag alone since W1-13) ──
   A grant saved in this browser ('tcc_entitlements', written by older Plans & Billing builds) never turns a layer on;
   any leftover copy is removed on load. A tile the registry marks entitled:true is ALWAYS shown (a server answer
   never hides a base tile). A paid tile (entitled:false: Investor Reporting, Tenant Portal) is shown only when the
   server says its feature is 'active' for the account signed in now: GET /api/billing/plan, or GET /api/entitlements
   when the plan route is not deployed (shared/fl-api-billing.js, window.flPlan). The answer is kept in memory only
   (STATE.entitlements: {account, at, features}), never in browser storage, and only for the account it was read for.
   past_due, canceled, inactive, a failed read, signed out, or no flPlan on the page: the paid tile stays hidden, as
   before. This is display only: the server's own gates (require_entitlement, investor_gate) decide every read. */
const ENT_KEY = 'tcc_entitlements';
try { localStorage.removeItem(ENT_KEY); } catch(e){}
let entSeq = 0;
// (typeof guards: tests/w113_boot_guard.test.js runs this block on its own, with no window, STATE or Auth)
function entAnswer(){ return typeof STATE !== 'undefined' ? (STATE.entitlements || null) : null; }
function entHelper(){ return typeof window !== 'undefined' ? (window.flPlan || null) : null; }
function entAccount(){ return typeof Auth !== 'undefined' ? Auth.tokenAddr() : ''; }
function entSignature(e){
  if (!e) return '';
  return e.account + '|' + Object.keys(e.features).sort().map(f => f + ':' + e.features[f].status).join(',');
}
const Entitlement = {
  overrides(){ return {}; },
  has(feature){
    const e = entAnswer(), who = e ? entAccount() : '';
    if (!e || !who || e.account !== who || typeof feature !== 'string') return false;
    return Object.prototype.hasOwnProperty.call(e.features, feature) && e.features[feature].status === 'active';
  },
  isEntitled(l){
    if (!l) return false;
    if (l.entitled !== false) return true;
    const P = entHelper(), e = entAnswer();
    if (!P || !e) return false;
    const f = P.featureFor(l, e.norm);
    return !!f && Entitlement.has(f);
  },
  // Reads the account's add-ons again. Resolves to true when what the board shows changed (and re-draws the home).
  load(){
    const seq = ++entSeq;
    const before = entSignature(STATE.entitlements);
    const done = (next) => {
      if (seq !== entSeq) return false;           // an older read landing after a newer one is dropped
      STATE.entitlements = next;
      const changed = entSignature(next) !== before;
      if (changed && STATE.registry && $('home')) renderHome();
      return changed;
    };
    const who = entAccount();
    if (!window.flPlan || !Auth.isReal(STATE.user) || !boardSignedIn() || !who) return Promise.resolve(done(null));
    return Promise.resolve(flPlan.read()).then(r => {
      if (r && r.status === 404) return Promise.resolve(flPlan.entitlements()).then(e => flPlan.normalize(r, e, STATE.registry));
      return flPlan.normalize(r, null, STATE.registry);
    }).then(norm => {
      if (!norm || norm.source === 'none') return done(null);       // fail closed: a failed read shows no paid tile
      if (entAccount() !== who) return done(null);                   // the account changed while asking
      return done({ account: who, at: Date.now(), features: norm.features, norm: norm });
    }, () => done(null));
  }
};

/* ── enabled + entitlement + role-scope filter (the licensing/role boundary) ── */
function visibleLayers(){
  let ls = (STATE.registry.layers||[]).filter(l => l.enabled !== false && Entitlement.isEntitled(l));
  // Field role: scoped to ONE layer/job. Read-only/Owner/Admin see all entitled layers.
  if (STATE.role === 'field' && STATE.scope) ls = ls.filter(l => l.id === STATE.scope);
  // Member role: UI-scoped to granted sections (section_lead) + tiles + baseline (Inbox/Calendar).
  // NOTE: UX only — a determined user can unhide; real access control is server-side at the auth phase (TD-101).
  // Applies only when the access names sections or tiles (a hand-made demo record); a server member's access is per
  // company (/api/me entity_codes), which hides no tile — the server shows each tile only the granted companies' rows.
  else if (STATE.role === 'member' && STATE.user && STATE.user.access &&
           (Array.isArray(STATE.user.access.sections) || Array.isArray(STATE.user.access.tiles))) {
    const a = STATE.user.access, base = ['inbox','calendar'];
    ls = ls.filter(l => base.indexOf(l.id) >= 0 || (a.sections||[]).indexOf(l.section_lead) >= 0 || (a.tiles||[]).indexOf(l.id) >= 0);
  }
  return ls;
}
function layersInGroup(g){ return visibleLayers().filter(l => l.group === g); }
function layerById(id){ return (STATE.registry.layers||[]).find(l => l.id === id); }

/* ════════════════════════════════════════════════════════════════
   CHROME (verbar, global TARS button, header, AI summary, footer)
   ════════════════════════════════════════════════════════════════ */
// SAMPLE-DATA banner — shown ONLY when the demo/sandbox account is signed in (isDemoAccount), so
// seeded sample figures can never be mistaken for real financials (the #1 honesty rule).
// Self-styled — the shell doesn't load artifact.css, so we inline an amber notice (no shared CSS).
function sampleDataBanner(){
  try{
    if (!isDemoAccount()) return '';
    return '<div class="fl-sample-banner" role="note" style="margin:10px 0 0;padding:9px 13px;'+
      'border-radius:10px;background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.45);'+
      'color:#f6c453;font-size:12.5px;line-height:1.5;font-weight:600">'+
      '🧪 <b>SAMPLE DATA</b> — this is the demo account. Every figure shown is sandbox/sample data '+
      'for walkthrough purposes, <b>not real ECH financials</b>.</div>';
  }catch(e){ return ''; }
}
// ── who is signed in, where people look for it ──
// The top-right corner: of the ribbon, and of an open tile (the drill-in overlay covers the ribbon, so that
// corner used to read "Ask <employee>" and nothing else). A local demo session says it is not signed in, and
// offers the way to sign in; a real one names the account and offers the way out.
function isDemoSession(){ return !!(STATE.user && STATE.user.demo === true); }
// The line states the sign-in FACT — is there a live token, and whose — not what the board's own record says.
// With a token it names the token's account, whatever the record is; with none it says "not signed in" and
// offers the way to sign in. (If the script that holds the token never loaded, only the record is left to go by.)
// The NAME comes from the token's stored address alone (flAuth.email): a token whose owner is not stored is
// "Signed in" with no name, and a local demo record's typed address is never the name — it is not an account.
function identityHtml(){
  const u = STATE.user || {};
  const can = !!(window.flApi && flApi.authed);
  const live = can ? !!flApi.authed() : !isDemoSession();
  if (!live)
    return (isDemoSession() ? '<b>Demo</b> — not signed in' : '<b>Not signed in</b>')+
      ' <button type="button" class="vb-signout" data-id-act="signin">sign in</button>';
  const em = (window.flAuth && flAuth.email) ? (flAuth.email() || '') : (isDemoSession() ? '' : (u.contact || u.email || ''));
  return em ? 'Signed in as <b>'+esc(em)+'</b>' : 'Signed in';
}
// ...and it follows the fact when the fact changes under an open page: another tab or a tile signs in, signs out
// or loses the session (storage event), this window's own session ends (announced by fl-auth.js), or a data
// read has just come back (updLiveBar).
// Each line is rewritten only when its text changes: a rewrite drops keyboard focus from a button in it ("sign in",
// an open tile's "sign out"), and a token renewal or a first company created announce themselves without changing it.
function refreshIdentity(){
  const id = $('vb-id'); if (id){ const h = identityHtml(); if (id.innerHTML !== h) id.innerHTML = h; }
  if ($('drill-id')) mountDrillIdentity();
}
window.addEventListener('storage', e => { if (!e || e.key === null || e.key === 'fl_auth_token' || e.key === 'fl_auth_email') refreshIdentity(); });
window.addEventListener('fl:auth-ended', refreshIdentity);
function signOutEverywhere(){ Auth.signOut(); if(window.flAuth) flAuth.signOut(); location.reload(); }
function mountDrillIdentity(){
  const panel = $('panel'); if (!panel) return;
  let bar = $('drill-id');
  if (!bar){ bar = document.createElement('div'); bar.id = 'drill-id'; bar.className = 'idbar'; panel.insertBefore(bar, panel.firstChild); }
  const h = '<span>'+identityHtml()+'</span>'+securityBtn()+
    '<button type="button" class="vb-signout" data-id-act="signout">sign out</button>';
  if (bar.innerHTML !== h) bar.innerHTML = h;
}
// A tile's sign-in card (or the demo's "sign in") asks for the sign-in form. A tile is an <iframe> and cannot
// show it itself. If a session is in fact live, the tile is simply stale: reload it.
function requestSignIn(){
  if ($('login-gate')) return;
  if (window.flApi && flApi.authed && flApi.authed()){
    const fr = $('drill-iframe'); if (fr) { try { fr.contentWindow.location.reload(); } catch(e){} }
    return;
  }
  if (typeof syncSignIn === 'function' && typeof resumeAfterSignIn === 'function'){
    syncSignIn();                        // a real session without its token: the "session ended" form, returning here
    if ($('login-gate')) return;
    const setupWasOpen = !!($('setup-modal') && $('setup-modal').classList.contains('on'));
    closeSetupModal();                   // a local demo, or nobody: the plain form, with a way back ("Not now");
    const was = STATE.user;              // the same demo keeps this page, anyone else loads a fresh one
    renderLoginGate({ onSignedIn: () => resumeAfterSignIn(was), notNow: true, restoreSetup: setupWasOpen });
  } else {
    Auth.signOut(); location.reload();   // without those helpers: the plain route to the sign-in form
  }
}
document.addEventListener('click', e => {
  const b = e.target && e.target.closest ? e.target.closest('[data-id-act]') : null;
  if (!b) return;
  if (b.getAttribute('data-id-act') === 'signout') signOutEverywhere();
  else if (b.getAttribute('data-id-act') === 'signin') requestSignIn();
  else if (b.getAttribute('data-id-act') === 'security' && hasSecurity()) { try { flAuth.openSecurity(); } catch(err){} }
});
// W3-11's Account page (change password, sign out everywhere, two-step sign-in): offered only when fl-auth.js has it,
// and only to a live sign-in. W3-11 never edits this file; the board feature-detects it.
function hasSecurity(){ return !!(window.flAuth && typeof flAuth.openSecurity === 'function'); }
function themeBtn(){
  return window.flTheme ? '<button type="button" class="vb-signout" id="theme-btn">'+(flTheme.get() === 'dark' ? 'light look' : 'dark look')+'</button>' : '';
}
document.addEventListener('click', e => {
  const b = e.target && e.target.closest ? e.target.closest('#theme-btn') : null;
  if (!b || !window.flTheme) return;
  flTheme.set(flTheme.get() === 'dark' ? 'light' : 'dark');     // an open tile hears it through the storage event
  b.textContent = flTheme.get() === 'dark' ? 'light look' : 'dark look';
});
function securityBtn(){
  const live = !!(window.flApi && flApi.authed && flApi.authed());
  return hasSecurity() && live ? '<button type="button" class="vb-signout" data-id-act="security">security</button>' : '';
}
// Phase 2 (+ polish) — setup entry. Shows until setup is COMPLETE (not merely explored), so
// "explore on my own" is never a one-way door: a persistent path back to setup always remains.
// First run = the prominent flashing CTA on the locked board; after exploring = a compact resume bar.
// Phase 3 swaps the click target from the global TARS chat to the TARS-led onboarding engine.
// Wrong-words dispatch, item C: both are decided by two browser keys and no request, so they can say nothing about a
// person's companies. Setting up an account is the business of the owner of a NEW account (the access fact: 'empty').
// Everyone else keeps the way onto the board ("explore on my own") with words that promise nothing, and is not told
// "Setup isn't finished" — there is no setup of theirs to finish. Re-drawn when the access fact lands (tcc:access).
function renderSetupEntry(){
  var host = $('tars-btn'); if(!host) return;
  var old = document.getElementById('tars-firstrun'); if(old) old.remove();
  if (STATE.role === 'field') return;            // scoped field role: no setup entry
  if (STATE.role === 'member') return;           // a member (server role 'user'): the account is its owner's to set up
  if (setupComplete()) return;                   // setup finished -> no entry at all
  if (isDemoAccount()) return;                   // demo/synthetic tenant: no setup funnel
  var g = STATE.tenant.global_agent || {};
  var name = esc(g.name||'TARS');
  var building = STATE.accessKind === 'empty';   // the owner of a new account, who sets it up
  var firstRun = !boardUnlocked();               // locked board, hasn't explored yet
  if (!firstRun && !building) return;            // nothing true to say: no resume bar
  var el = document.createElement('div');
  el.id = 'tars-firstrun';
  var goSetup = function(){ try{ if(window.Agents && Agents.openSetup) Agents.openSetup(); else if(window.Agents && Agents.openGlobal) Agents.openGlobal(); }catch(e){} };
  if (firstRun){
    el.className = 'setup-cta';
    el.innerHTML =
      '<div class="setup-cta-row">'+
        '<span style="flex:0 0 auto">'+tarsSvg(28)+'</span>'+
        '<div style="flex:1">'+
          (building
            ? '<b>Welcome to Foundation Layer.</b> Your areas are locked until they’re set up. '+
              name+' will walk you through it — your business, your entities, and which areas to turn on — '+
              'and file everything as you go. Prefer hands-on? Explore on your own; you can come back to setup anytime.'
            : '<b>Welcome to Foundation Layer.</b> On this browser the board starts with its areas closed. '+
              'Explore on your own to open them all, or let '+name+' turn on the ones you use.')+
        '</div>'+
      '</div>'+
      '<div class="setup-cta-btns">'+
        '<button type="button" class="btn primary setup-cta-go" id="tfr-go">'+(building ? '🚀 Set up with '+name : 'Turn areas on with '+name)+'</button>'+
        '<button type="button" class="btn" id="tfr-later">I’ll explore on my own →</button>'+
      '</div>'+
      '<div class="small muted" id="tfr-msg" role="status" style="margin-top:6px"></div>';
  } else {
    el.className = 'setup-resume';
    el.innerHTML =
      '<span style="flex:0 0 auto">'+tarsSvg(20)+'</span>'+
      '<span class="setup-resume-tx"><b>Setup isn’t finished.</b> '+name+' can pick up where you left off and turn on the rest.</span>'+
      '<button type="button" class="btn primary" id="tfr-go">Set up with '+name+'</button>';
  }
  host.parentNode.insertBefore(el, host.nextSibling);
  var go=document.getElementById('tfr-go'), later=document.getElementById('tfr-later');
  if(go) go.onclick=goSetup;
  // explore != setup complete. setBoard repaints (CTA -> resume bar, board unlocked) and saves it on the account; offline
  // it is refused and said here, with nothing changed.
  if(later) later.onclick=function(){
    setBoard(function(b){ b.explored = true; }).then(function(r){
      var m = document.getElementById('tfr-msg');
      if (m && r && !r.ok && r.msg) m.textContent = r.msg;
    });
  };
}
window.addEventListener('tcc:access', () => { if (STATE.tenant) renderSetupEntry(); });

function renderChrome(){
  const b = (STATE.tenant.branding)||{};
  const u = STATE.user || {};
  const roleLabel = roleLabelText();
  const now = new Date();
  const dateStr = now.toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
  const scopeStr = (STATE.role==='field'&&STATE.scope) ? ' · '+esc((layerById(STATE.scope)||{}).title||STATE.scope) : '';

  // TOP RIBBON — brand · who/when · live + refresh + sign out.
  // (Source chips moved DOWN onto each group's header — see groupChipsInner.)
  $('verbar').innerHTML =
    '<div class="vb-brand">'+flMark(24)+'<b>FL&nbsp;CC</b></div>'+
    '<div class="vb-meta"><b>'+dateStr+'</b><span>'+timeOfDay()+(u.name && u.name!==roleLabel ? ' · '+esc(u.name) : '')+' · '+esc(roleLabel)+scopeStr+'</span></div>'+
    '<div class="vb-status">'+
      '<span class="live" id="live-wrap"><span class="pulse"></span> <span id="live-label">Live</span></span>'+
      '<button class="aibtn" id="approvals-btn" type="button" hidden style="display:none"></button>'+   // W3-10: "N to review" (paintApprovals)
      '<button class="aibtn" id="refresh-btn" type="button">↻ REFRESH</button>'+
    '</div>';
  $('approvals-btn').onclick = openApprovals;
  paintApprovals();
  // who is signed in + the way out: one right-aligned line above the ribbon — the page's top-right corner at any
  // width (inside the ribbon it wrapped to a second row). "sign out" moved here from the ribbon with its id.
  let top = $('top-id');
  if (!top){ top = document.createElement('div'); top.id = 'top-id'; top.className = 'idbar'; $('verbar').parentNode.insertBefore(top, $('verbar')); }
  top.innerHTML = '<span id="vb-id">'+identityHtml()+'</span>'+themeBtn()+securityBtn()+
    '<button type="button" id="signout-btn" class="vb-signout">sign out</button>';
  $('signout-btn').onclick = signOutEverywhere;
  $('refresh-btn').onclick = forceRefresh;   // this ribbon is redrawn on every board refresh; a redrawn button had no handler
  if (STATE.status.fl) updLiveBar();         // ...and its label says what the last read said, not a bare "Live"
  if ($('ov') && $('ov').classList.contains('on')) mountDrillIdentity();   // an open tile's corner follows too

  // global TARS button — pinned at top; hidden for the scoped Field role
  const g = STATE.tenant.global_agent || {};
  const tarsBtn = $('tars-btn');
  if (fieldHomeOn()){                        // the field home has no TARS button (W3-10: a member's field view too)
    tarsBtn.style.display = 'none';
  } else {
    tarsBtn.style.display = '';
    tarsBtn.innerHTML =
      '<span class="tarsav">'+tarsSvg(26)+'</span>'+
      '<span class="tarstxt"><b>Ask '+esc(g.name||'TARS')+'</b><span>'+esc(g.tagline||'your on-call AI employee')+'</span></span>'+
      '<span style="margin-left:auto;color:var(--purple);font-size:18px">▸</span>';
  }

  renderSetupEntry();

  // header — tenant title only (date / role / sign-out moved up into the ribbon)
  $('head').innerHTML =
    '<h1>'+esc(b.title||STATE.tenant.name||'')+(b.title_accent?' <span>'+esc(b.title_accent)+'</span>':'')+'</h1>'+
    sampleDataBanner();

  // Daily Brief now renders as its own lasso (renderBriefGroup); hide the legacy summary block.
  $('ai-summary').style.display = 'none';

  // footer
  $('foot').innerHTML = 'Foundation Layer · Command Center<br>a figure we do not know shows a dash, never a guess';
}

/* ════════════════════════════════════════════════════════════════
   LOGIN GATE — light, plug-and-play. Primary path = email + password
   (Supabase Auth when configured). "Try the demo →" drops into the seeded
   sandbox account in one click; "Continue without an account" opens the
   advanced local demo roles (Admin / Read-only / Field). Magic-link / SMS
   OTP is the team-phase upgrade (needs an email/SMS provider — not wired).
   ════════════════════════════════════════════════════════════════ */
function deriveName(contact, role){
  if (role==='owner') return (STATE.tenant.operator && STATE.tenant.operator.greeting_name) || 'Owner';
  if (contact && contact.indexOf('@')>0) return contact.split('@')[0];
  return ({admin:'Staff', viewer:'Viewer', field:'Field user', tenant:'Tenant'})[role] || 'User';
}
// opts.onSignedIn — what to do once signed in (default: start the app; mid-visit: resumeAfterSignIn).
// opts.notNow — the form was asked for by a "sign in" press over a page that is fine without one (a local demo):
//   it offers "Not now", which puts the form away and leaves that page as it was.
// opts.restoreSetup — the setup modal was open and was closed to show the form: it comes back when the form goes
//   and the page is kept.
function renderLoginGate(opts){
  opts = opts || {};
  const b = (STATE.tenant.branding)||{};
  const real = !!(window.flAuth && flAuth.configured());
  // A person whose session ended is told so — they did sign in; it is not their first time here.
  const was = (window.flAuth && flAuth.ended) ? flAuth.ended() : null;
  // Under the form, the page is out of reach: nothing beneath it stays in the tab order or is read out (Enter on an
  // unseen "Back" used to close the open tile; on an unseen "sign out", to reload to a plain form). The form takes
  // focus when it appears; when it goes, what was under it is reachable again and focus returns where it was.
  let covered = [], prevFocus = null;
  // The form goes: after a sign-in that keeps this page, or on "Not now".
  const close = () => {
    window.removeEventListener('storage', onOtherTab);
    el.remove();
    covered.forEach(n => n.removeAttribute('inert'));
    if (prevFocus && prevFocus.focus && document.contains(prevFocus)) { try { prevFocus.focus(); } catch(e){} }
    // W6-09: a dialog opened while the form was up (a tile's open-layer / ask-TARS message) waited; it is modal now
    if (window.FLDialog && FLDialog.resume) FLDialog.resume();
    // W6-09: the setup modal comes back as a dialog again (modal, focus inside), after focus is given back above
    if (opts.restoreSetup && $('setup-modal')){ const sm = $('setup-modal'); sm.classList.add('on'); document.body.style.overflow = 'hidden'; openSetupDialog(sm); }
  };
  // The form stays up while the next step runs, and goes only if that step keeps this page (a step that reloads
  // the page says so — then nothing of the screen underneath is shown in between).
  // ONCE. Two tabs at the form, "Sign in" pressed in both before either answer is back: the tab answered later was
  // let through by the other tab's sign-in (onOtherTab) and again by its own answer, and started the app twice —
  // every global listener wired twice, a tile's question reaching the assistant twice. (One tab, a slow sign-in,
  // then "Enter demo" did the same.) The second time through does nothing — unless that answer is for a different
  // account than this tab started as: then this page is someone else's, and it is reloaded.
  let finished = false;
  const done = () => {
    window.removeEventListener('storage', onOtherTab);
    if (finished){ if (accountMoved()) location.reload(); return; }
    finished = true;
    let r;
    try { r = (opts.onSignedIn || startApp)(); }
    catch(e){ finished = false; throw e; }        // the step failed: it may be tried again, and the page is not left inert
    finally { if (r !== 'reloading') close(); }
  };
  // Signed in from ANOTHER tab while this form is up: this tab must not go on saying "your session has ended"
  // over a live session, with no way on but typing the password a second time. (The token, its address and the
  // board's record arrive as separate events, in any order; act once the token and its address are there — the
  // record is built from them if nothing wrote one, as on the "Get set up" page.)
  const onOtherTab = e => {
    if (e && e.key !== null && e.key !== 'fl_auth_token' && e.key !== 'fl_auth_email' && e.key !== AUTH_KEY) return;
    if (!document.body.contains(el)) { window.removeEventListener('storage', onOtherTab); return; }
    if (!(Auth.canTell() && flApi.authed())) return;
    followToken();
    if (Auth.session()) done();
  };
  window.addEventListener('storage', onOtherTab);
  const scopeOpts = (STATE.registry.layers||[]).filter(l => l.drilldown)
    .map(l => '<option value="'+esc(l.id)+'">'+esc(l.title)+'</option>').join('');
  const el = document.createElement('div');
  el.className = 'gate'; el.id = 'login-gate';
  el.innerHTML =
    '<div class="gate-card">'+
      '<div class="gate-logo">'+flMark(58)+'</div>'+
      '<h2>'+esc(b.title||STATE.tenant.name||'Foundation Layer')+(b.title_accent?' <span>'+esc(b.title_accent)+'</span>':'')+'</h2>'+
      '<p class="gate-sub">Your real-estate investing co-pilot.</p>'+
      (was ? '<div class="gate-note" id="gate-ended" role="status" style="margin:0 0 6px;color:var(--txt);font-size:12.5px;'+
        'background:var(--surf2);border:1px solid var(--line);border-radius:8px;padding:9px 11px;text-align:left">'+
        '<b>Your session has ended.</b> You were signed in on this browser, and that sign-in is no longer valid. '+
        'Sign in again to carry on — nothing you saved is lost.</div>' : '')+
      '<label for="gate-email">Email</label>'+
      '<input id="gate-email" type="email" placeholder="you@company.com" autocomplete="username">'+
      '<label for="gate-pass">Password</label>'+
      '<input id="gate-pass" type="password" placeholder="••••••••" autocomplete="current-password">'+
      '<button class="gate-btn primary" type="button" id="gate-signin">Sign in</button>'+
      (real ? '<button class="gate-link" type="button" id="gate-forgot" style="margin-top:4px">Forgot password?</button>' : '')+
      (opts.notNow ? '<button class="gate-link" type="button" id="gate-notnow" style="margin-top:4px">Not now</button>' : '')+
      '<div class="gate-note" id="gate-err" style="display:none;color:var(--red)"></div>'+
      (real ? '<button class="gate-link" type="button" id="gate-create-toggle" aria-expanded="false" aria-controls="gate-create">Create an account <span aria-hidden="true">▾</span></button>'+
        '<div id="gate-create" style="display:none">'+
          '<label for="gate-code">Access code</label>'+
          '<input id="gate-code" type="text" placeholder="invitation code" autocomplete="one-time-code">'+
          '<label for="gate-company">Company name <span style="font-weight:400">(optional)</span></label>'+
          '<input id="gate-company" type="text" maxlength="120" placeholder="e.g. your company’s name" autocomplete="organization">'+
          '<button class="gate-btn primary" type="button" id="gate-create-btn">Create account &amp; sign in</button>'+
          '<div class="gate-note">Invite-only. Uses the email + password above, plus the access code you were given. Creates your own empty workspace.</div>'+
        '</div>' : '')+
      '<button class="gate-btn" type="button" id="gate-try-demo">Try the demo →</button>'+
      '<div class="gate-note">One click into a sandbox account with labeled sample data — no signup.</div>'+
      '<button class="gate-link" type="button" id="gate-adv-toggle" aria-expanded="false" aria-controls="gate-adv">Continue without an account (demo) <span aria-hidden="true">▾</span></button>'+
      '<div id="gate-adv" style="display:none">'+
        '<label for="gate-role">Role</label>'+
        '<select id="gate-role"><option value="owner">Owner (full)</option><option value="admin">Admin / Staff</option><option value="viewer">Read-only / Viewer</option><option value="field">Field (one job)</option></select>'+
        '<div id="gate-scope-wrap" style="display:none"><label for="gate-scope">Field scope — one layer/job</label><select id="gate-scope">'+scopeOpts+'</select></div>'+
        '<button class="gate-btn" type="button" id="gate-demo">Enter demo (local, this browser)</button>'+
      '</div>'+
      '<a class="gate-link" href="./onboarding/">New here? Get set up →</a>'+
      '<div class="gate-note">'+(real
        ? 'Sign in with your Foundation Layer account (Supabase Auth) — your session syncs deals + scoped data to the backend. No account yet? Use demo.'
        : 'Auth not configured — demo session only (local, this browser).')+'</div>'+
    '</div>';
  prevFocus = document.activeElement;
  covered = Array.from(document.body.children).filter(n => n.tagName !== 'SCRIPT' && !n.hasAttribute('inert'));
  covered.forEach(n => n.setAttribute('inert', ''));
  document.body.appendChild(el);
  if (was && was.email) el.querySelector('#gate-email').value = was.email;   // set as a value, never as markup
  el.querySelector(was && was.email ? '#gate-pass' : '#gate-email').focus();   // the address is filled in: the password is next

  const notNow = el.querySelector('#gate-notnow');
  if (notNow) notNow.onclick = close;   // back to the page as it was: nothing reloads, nothing is signed in

  const role = el.querySelector('#gate-role');
  el.querySelector('#gate-adv-toggle').onclick = () => { const a=el.querySelector('#gate-adv'); a.style.display = a.style.display==='none'?'block':'none';
    el.querySelector('#gate-adv-toggle').setAttribute('aria-expanded', String(a.style.display==='block')); };
  role.onchange = () => { el.querySelector('#gate-scope-wrap').style.display = role.value==='field'?'block':'none'; };

  // "Try the demo" — prefill the seeded demo account + focus the password so it's one field, not two.
  // (A real JWT is required for the seeded server data to render, so we route through the real sign-in
  // rather than a JWT-less local session — which would land on an unlocked-but-empty board. Shipping
  // the sample password for a zero-typing one-click is the owner's call — kept out of the repo per the brief.)
  el.querySelector('#gate-try-demo').onclick = () => {
    el.querySelector('#gate-email').value = 'demo@foundationlayerhq.com';
    const err = el.querySelector('#gate-err');
    err.style.display = 'block'; err.style.color = 'var(--mut)';
    err.textContent = 'Demo account prefilled — enter the sample password (in the demo run sheet), then Sign in.';
    el.querySelector('#gate-pass').focus();
  };

  // Demo path — cosmetic local session (no JWT). The no-lockout fallback.
  el.querySelector('#gate-demo').onclick = () => {
    const r = role.value || 'owner';
    Auth.signIn({
      name: deriveName(el.querySelector('#gate-email').value||'', r), role: r,
      tenant: STATE.tenant.tenant_id || 'default',
      contact: (el.querySelector('#gate-email').value||'').trim() || null,
      scope: r==='field' ? (el.querySelector('#gate-scope').value || null) : null,
      demo: true, at: new Date().toISOString()
    });
    done();
  };

  // Real path — Supabase email+password -> JWT (stored by flAuth for the API) + a session.
  async function realSignIn(){
    const email = (el.querySelector('#gate-email').value||'').trim();
    const pass = el.querySelector('#gate-pass').value||'';
    const err = el.querySelector('#gate-err');
    err.style.color = 'var(--red)';   // a prior "Forgot password?"/demo note muted it; sign-in errors are red
    if(!email || !pass){ err.style.display='block'; err.textContent='Enter your email and password.'; return; }
    const btn = el.querySelector('#gate-signin'); btn.disabled=true; btn.textContent='Signing in…';
    const res = await flAuth.signIn(email, pass);
    btn.disabled=false; btn.textContent='Sign in';
    if(res && res.error){ err.style.display='block'; err.textContent=res.error; return; }
    const finish = () => {
      Auth.signIn({ name: email.split('@')[0], tenant: STATE.tenant.tenant_id||'default',   // no role: the server's (/api/me)
        contact: email, supabase: true, at: new Date().toISOString() });
      done();
    };
    if (mfaStep(res, err, btn, finish)) return;   // W3-11: a two-step code first; the session is written only after it
    finish();
  }
  // W3-11 hook. When the sign-in answers {mfa_required:true}, the board's record is written (and the app started) only
  // once flAuth.mountMfaChallenge says the code was accepted (onDone). Without that hook the sign-in is not finished here:
  // it is said plainly, and nothing is written. Any other answer: false, and today's path runs unchanged.
  function mfaStep(res, err, btn, finish){
    if (!(res && res.mfa_required === true)) return false;
    if (window.flAuth && typeof flAuth.mountMfaChallenge === 'function'){
      if (btn) btn.disabled = true;
      flAuth.mountMfaChallenge(el.querySelector('#gate-form-host') || el, {
        onDone: () => { if (btn) btn.disabled = false; finish(); },
        onCancel: () => { if (btn) btn.disabled = false; err.style.display='block'; err.style.color='var(--red)';
          err.textContent='Two-step sign-in was cancelled — you’re not signed in.'; }
      });
      return true;
    }
    err.style.display='block'; err.style.color='var(--red)';
    err.textContent='This account asks for a two-step code, and this page can’t ask for it yet. You’re not signed in.';
    return true;
  }
  const signinBtn = el.querySelector('#gate-signin');
  signinBtn.onclick = real ? realSignIn : () => {
    const err = el.querySelector('#gate-err'); err.style.display='block';
    err.textContent = 'Auth not configured — use “Continue without an account (demo)”.';
  };
  el.querySelector('#gate-pass').addEventListener('keydown', e => { if (e.key==='Enter') signinBtn.click(); });

  // "Forgot password?" — email a recovery link to the /reset-password/ handler. Enumeration-safe:
  // GoTrue returns 200 whether or not the address has an account, and the confirmation below never
  // confirms existence. Needs the email field filled (reuses it); focuses it if empty.
  const forgotBtn = el.querySelector('#gate-forgot');
  if (forgotBtn) forgotBtn.onclick = async () => {
    const email = (el.querySelector('#gate-email').value||'').trim();
    const err = el.querySelector('#gate-err'); err.style.display='block';
    if(!email){ err.style.color='var(--mut)';
      err.textContent='Enter your email above first — we’ll send a password-reset link there.';
      el.querySelector('#gate-email').focus(); return; }
    forgotBtn.disabled=true; const _t=forgotBtn.textContent; forgotBtn.textContent='Sending…';
    const res = await flAuth.requestPasswordReset(email);
    forgotBtn.disabled=false; forgotBtn.textContent=_t;
    if(res && res.ok){ err.style.color='var(--mut)';
      err.textContent='If an account exists for '+email+', a password-reset link is on its way. Check your email (and spam). If it doesn’t arrive in a few minutes, contact your administrator.';
    } else if(res && res.error==='rate_limited'){ err.style.color='var(--red)';
      err.textContent='Too many requests — wait a minute and try again.';
    } else { err.style.color='var(--red)';
      err.textContent='Couldn’t send a reset link just now. Try again in a moment.'; }
  };

  // W5-08 magic-link sign-in. Both lines are inert while window.FL_MAGIC_LINK_ENABLED is unset (it is set nowhere):
  // no button is added, and flAuth.linkSession resolves {consumed:false}. A link that was taken signs the board in
  // the same way as a password sign-in (no role: the server's /api/me says that). The load-time result is taken ONCE
  // (_linkTaken): a later form in the same page (the session ended, the "sign in" chip) must not replay a link that
  // was already used — that wrote a record with no token behind it and reloaded the page over the open tile. The
  // record follows the live token (followToken), never an address read on its own.
  if (real && window.flAuth && typeof flAuth.mountMagicLink === 'function') flAuth.mountMagicLink(el);
  if (real && !_linkTaken && window.flAuth && flAuth.linkSession && typeof flAuth.linkSession.then === 'function'){
    flAuth.linkSession.then(r => {
      if (_linkTaken) return;
      _linkTaken = true;
      if (!document.body.contains(el)) return;     // the form went meanwhile: a taken link is followed by 'fl:auth-linked'
      if (r && r.consumed === true){
        if (!(Auth.canTell() && flApi.authed())) return;
        followToken();
        if (Auth.session()) done();
      } else if (r && r.error === 'link_expired'){
        const err = el.querySelector('#gate-err');
        if (err){ err.style.display = 'block'; err.style.color = 'var(--red)'; err.textContent = MAGIC_LINK_EXPIRED; }
      }
    }, () => { _linkTaken = true; });
  }

  // Create-account (access-code-gated → /api/signup). Reuses the email + password fields above and
  // adds the invitation code. On 201 it signs in through the SAME Supabase path (no token minted
  // here) and lands the new operator in their own empty workspace (self-serve entity next).
  const createToggle = el.querySelector('#gate-create-toggle');
  if (createToggle) createToggle.onclick = () => {
    const c = el.querySelector('#gate-create');
    c.style.display = c.style.display === 'none' ? 'block' : 'none';
    createToggle.setAttribute('aria-expanded', String(c.style.display === 'block'));
    if (c.style.display === 'block') el.querySelector('#gate-code').focus();
  };
  async function createAccount(){
    const email = (el.querySelector('#gate-email').value||'').trim();
    const pass  = el.querySelector('#gate-pass').value||'';
    const code  = (el.querySelector('#gate-code').value||'').trim();
    const coEl  = el.querySelector('#gate-company');
    const company = coEl ? (coEl.value||'').trim().slice(0, 120) : '';   // optional; fl-api.js sends it only when not empty
    const err = el.querySelector('#gate-err'); err.style.color = 'var(--red)';
    if(!email || !pass){ err.style.display='block'; err.textContent='Enter your email and password above, then the access code.'; return; }
    // W6-INT RC-2: the same shape the API checks (signup.py _clean_email / min_length=8), never stricter: an '@' with
    // something before it, a '.' after it, 5 characters at least; the password counted in characters as the API does.
    const at = email.indexOf('@'), dom = at >= 0 ? email.slice(at + 1) : '';
    if(at < 1 || dom.indexOf('.') < 0 || email.length < 5){ err.style.display='block'; err.textContent='Check the email address: it should look like name@example.com.'; return; }
    if(Array.from(pass).length < 8){ err.style.display='block'; err.textContent='Choose a password of at least 8 characters.'; return; }
    if(!code){ err.style.display='block'; err.textContent='Enter your invitation access code.'; return; }
    if(!window.flSignup){ err.style.display='block'; err.textContent='Sign-up is unavailable right now.'; return; }
    const btn = el.querySelector('#gate-create-btn'); btn.disabled=true; btn.textContent='Creating…';
    const r = await flSignup.create(email, pass, code, company);
    if(r && r.ok){
      btn.textContent='Signing in…';
      const s = await flAuth.signIn(email, pass);   // normal JWT path; no token minted client-side
      btn.disabled=false; btn.textContent='Create account & sign in';
      if(s && s.error){ err.style.display='block'; err.textContent='Account created — sign-in failed: '+s.error+'. Try Sign in.'; return; }
      const finish = () => {
        Auth.signIn({ name: email.split('@')[0], tenant: STATE.tenant.tenant_id||'default',   // no role: the server's (/api/me)
          contact: email, supabase:true, at:new Date().toISOString() });
        done();   // lands in their own empty workspace — create your first entity next
      };
      if (mfaStep(s, err, btn, finish)) return;
      finish();
      return;
    }
    btn.disabled=false; btn.textContent='Create account & sign in';
    err.style.display='block';
    const st = r ? r.status : 0;
    // the API's 503 says which: 'signup is not enabled' (no code set up) or 'sign-up is temporarily unavailable'
    const detail = r && r.body && typeof r.body.detail === 'string' ? r.body.detail : '';
    err.textContent = st===403 ? 'That access code isn\'t valid, has expired, or was already used.'
      : st===503 && detail === 'sign-up is temporarily unavailable' ? 'Sign-up is busy right now. Please try again shortly.'
      : st===409 ? 'An account with that email already exists — try Sign in.'
      : st===429 ? 'Too many attempts. Wait a few minutes and try again.'
      : st===422 ? 'Check the email address and use a password of at least 8 characters.'
      : st===503 ? 'Sign-up isn’t enabled yet. Ask your administrator for an invite.'
      : 'Couldn’t create the account just now. Please try again.';
  }
  const createBtn = el.querySelector('#gate-create-btn');
  if (createBtn) createBtn.onclick = createAccount;
}

function tarsSvg(s){
  return '<svg width="'+s+'" height="'+s+'" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="7" r="3.6" fill="#0a0a0b"/><path d="M4.5 21c0-4.1 3.4-7 7.5-7s7.5 2.9 7.5 7" fill="#0a0a0b"/><circle cx="12" cy="7" r="3.6" stroke="#0a0a0b"/></svg>';
}

/* Foundation Layer product mark — stacked strata bars + orange foundation underline
   (on-dark lockup form; bars light, base bar = brand orange). Used for FL CC product
   branding (ribbon + login). TARS (tarsSvg) stays the on-call ASSISTANT avatar. */
function flMark(s, bar){
  bar = bar || '#f4f4f5';
  return '<svg width="'+s+'" height="'+s+'" viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Foundation Layer">'+
    '<rect x="8" y="8"  width="14" height="4.4" rx="1.4" fill="'+bar+'"/>'+
    '<rect x="8" y="15" width="20" height="4.4" rx="1.4" fill="'+bar+'"/>'+
    '<rect x="8" y="22" width="26" height="4.4" rx="1.4" fill="'+bar+'"/>'+
    '<rect x="8" y="29.5" width="20" height="3.6" rx="1.8" fill="#f59e0b"/>'+
  '</svg>';
}

/* ════════════════════════════════════════════════════════════════
   HOME — groups + tiles
   ════════════════════════════════════════════════════════════════ */
function groupDef(id){ return (STATE.registry.groups||[]).find(g => g.id === id) || { id, render:'card' }; }

// Per-group visual identity — distinct accent + faint tint + icon, so each lasso
// reads as its own area without flood-coloring (status green/yellow/red keep their meaning).
const GROUP_STYLE = {
  brief:       { a:'#8b7ff0', bg:'rgba(139,127,240,.06)', ico:'🗞️' },
  overview:    { a:'#22d3ee', bg:'rgba(34,211,238,.05)',  ico:'🧭' },
  market:      { a:'#f59e0b', bg:'rgba(245,158,11,.06)',  ico:'📊' },
  portfolio:   { a:'#10b981', bg:'rgba(16,185,129,.06)',  ico:'🏠' },
  financial:   { a:'#3b82f6', bg:'rgba(59,130,246,.06)',  ico:'💰' },
  build:       { a:'#2dd4bf', bg:'rgba(45,212,191,.06)',  ico:'🏗️' },
  it:          { a:'#ec4899', bg:'rgba(236,72,153,.06)',  ico:'🌐' },
  admin:       { a:'#94a3b8', bg:'rgba(148,163,184,.06)', ico:'🗂️' },
  legal:       { a:'#c8a24a', bg:'rgba(200,162,74,.06)',  ico:'⚖️' }
};
// W3-INT: config/layers.json groups[i].style ({accent,bg,icon}) is the source; GROUP_STYLE is the fallback. The values
// land in a style attribute and the header, so only a #rrggbb accent, an rgba() tint and a short plain icon are taken.
function groupStyle(id){
  const r = regGroup(id), s = r && r.style;
  if (s && /^#[0-9a-fA-F]{6}$/.test(s.accent || '') && /^rgba\(\d{1,3},\d{1,3},\d{1,3},(0|1|0?\.\d+)\)$/.test(s.bg || '') &&
      plainWord(s.icon, 8) && !/[&;:]/.test(s.icon)) return { a:s.accent, bg:s.bg, ico:s.icon };
  return GROUP_STYLE[id] || {};
}
function collapsedSet(){ try { return new Set(JSON.parse(localStorage.getItem('tcc_collapsed')||'[]')); } catch(e){ return new Set(); } }

/* ── source chips (per group, W3-10) ──
   The chips sit on the header of the group whose tiles the source feeds: MARKET → FRED/CEN/REV (and DEALCHECK while a
   layer still names it) · OVERVIEW → FL (Capital Rules + System). Each chip says how its figures stand — live, stale, a
   snapshot, no figure yet, or not available to this sign-in — and opens a small panel that explains where the figures
   come from. Nothing here sends anyone to a vendor's sign-up page or to a raw API address: the host keeps the market
   feeds (FL_SYSTEM_REQUIREMENTS_MANIFEST.md), and there is nothing for an owner to connect. */
function groupSrcTags(grpId){
  const tags = [];
  layersInGroup(grpId).forEach(l => { if (l.source_tag && !tags.includes(l.source_tag)) tags.push(l.source_tag); });
  if (grpId === 'overview' && !tags.includes('FL')) tags.unshift('FL');   // FL feeds Capital Rules + System
  // a drawn market figure is credited to the source it came from (a Census figure on a REV tile shows a CEN chip)
  const H = HM();
  if (grpId === 'market' && H && H.cardTags) H.cardTags(srcCtx()).forEach(t => { if (!tags.includes(t)) tags.push(t); });
  return tags;
}
function srcCtx(){ return { layers: layersInGroup('market'), market: STATE.market, snaps: marketSnaps(), area: STATE.area, flStatus: STATE.status.fl }; }
// 'live' | 'stale' | 'snapshot' | 'none' | 'off' | 'checking'
function srcState(tag){
  const H = HM();
  if (H) return H.srcState(tag, srcCtx());
  if (tag === 'FL') return (STATE.status.fl === 'ok' || STATE.status.fl === 'refused') ? 'live' : STATE.status.fl === 'down' ? 'off' : 'checking';
  return 'off';
}
const SRC_CHIP_WORDS = { live:'live', stale:'stale — the newest figure is old', snapshot:'snapshot — saved figures with their date',
  none:'no figure yet', off:'not available for this sign-in right now', checking:'checking…' };
const SRC_CHIP_STYLE = {
  stale:'background:var(--yellowbg);color:var(--yellow);border:1px solid var(--yellowln)',
  snapshot:'background:var(--yellowbg);color:var(--yellow);border:1px solid var(--yellowln)',
  none:'background:var(--surf2);color:var(--mut);border:1px solid var(--line)',
  checking:'background:var(--surf2);color:var(--mut);border:1px solid var(--line)'
};
function srcChip(tag){
  const st = srcState(tag);
  const words = tag === 'DEALCHECK' ? 'not connected — DealCheck import is not built' : (SRC_CHIP_WORDS[st] || '');
  const base = st === 'live' ? ' conn-on' : st === 'off' ? ' conn-off' : '';
  return '<button type="button" class="srcpill conn-'+esc(st)+base+'" data-srcinfo="'+esc(tag)+'" data-state="'+esc(st)+'" '+
    'title="'+esc(tag+': '+words+' — tap for where this comes from')+'" aria-label="'+esc(tag+': '+words+'. Tap for where this comes from.')+'" '+
    'style="cursor:pointer;font-family:inherit;'+(SRC_CHIP_STYLE[st] || '')+'"><span class="cdot"'+
    (SRC_CHIP_STYLE[st] ? ' style="background:currentColor"' : '')+'></span>'+esc(tag)+'</button>';
}
function groupChipsInner(grpId){ return groupSrcTags(grpId).map(srcChip).join(''); }
// The chip's panel: the source, the newest figure date, who keeps it up, and one way on.
function srcInfoFor(tag){
  const H = HM();
  if (H) return H.srcInfo(tag, srcCtx());
  return { tag, name: tag, state: srcState(tag), words: '', newest: '', keeper: '', open: tag === 'FL' ? 'system' : 'market-info-catalog',
    openLabel: tag === 'FL' ? 'Open the System tile' : 'Open the Market catalog' };
}
function openSrcInfo(tag){
  const info = srcInfoFor(tag);
  const newest = tag === 'FL' || tag === 'DEALCHECK' ? '' :
    '<div class="small" style="margin:6px 0"><b>Newest figure:</b> '+esc(info.newest || 'none yet')+'</div>';
  showSetupModal(
    '<div class="setup-modal-top"><span class="setup-modal-title" id="setup-modal-title">'+esc(info.name)+'</span>'+
      '<button type="button" class="setup-x" data-act="close" aria-label="Close">✕</button></div>'+
    '<div class="setup-sec"><div class="src-info-state" data-state="'+esc(info.state)+'" style="font-weight:700">'+esc(info.words)+'</div>'+newest+
      '<div class="small muted src-info-keeper">'+esc(info.keeper)+'</div></div>'+
    '<div class="setup-btns"><button type="button" class="btn primary" data-act="open" data-open="'+esc(info.open)+'">'+esc(info.openLabel)+'</button></div>');
  const card = $('setup-modal-card');
  card.querySelectorAll('[data-act=close]').forEach(b => { b.onclick = closeSetupModal; });
  const go = card.querySelector('[data-act=open]');
  if (go) go.onclick = () => { closeSetupModal(); openLayer(info.open); };
}
document.addEventListener('click', e => {
  const b = e.target && e.target.closest ? e.target.closest('[data-srcinfo]') : null;
  if (!b) return;
  e.preventDefault(); e.stopPropagation();
  openSrcInfo(b.getAttribute('data-srcinfo'));
});
function refreshGroupChips(){
  document.querySelectorAll('[data-srcgrp]').forEach(el => {
    el.innerHTML = groupChipsInner(el.getAttribute('data-srcgrp'));
  });
}

// ── New-operator first run (first proving-run find #1) ─────────────────────
// A REAL signed-in account with ZERO entity grants gets 403 from GET /api/entities
// (require_entity_scope) while POST /api/entities is exactly the self-serve create it is
// supposed to use (TD-086). That 403 must read as "new operator — create your first company",
// never as a read-only app or an outage. FE-only: detection + a form; authorization stays
// entirely server-side (the server namespaces member codes + grants ownership atomically).
let accessSeq = 0;   // each read of the fact is numbered: an answer older than the newest ask never lands (TD-266 DE-1)
function checkNewOperator(){
  if (!(window.flApi && flApi.authed && flApi.authed() && flApi.callX)) return;   // demo/local: skip
  const seq = ++accessSeq;
  return flApi.callX('GET', '/api/entities').then(r => {
    if (!r || seq !== accessSeq) return;   // a newer read was asked meanwhile (this one outran its limit): that one's answer lands
    const isNew = r.status === 403 || (r.ok && Array.isArray(r.data) && r.data.length === 0);
    if (!isNew){
      if (!r.ok){ unreadAccess(null); return; }   // a failed read: the last fact stands, but no offer to create does (TD-266 DE-2)
      settleAccess(false, { kind:'has', mayCreate:false, why:'listed' }); return;
    }
    // WHICH kind of "no company" this is (shared/fl-access.js): given none, or an account that has none yet.
    const done = a => {
      if (seq !== accessSeq) return;
      // 'unknown' from a re-read (the roster failed, or ran past its limit) is a read that said nothing, like a failed
      // list read: "You don't have access" is not replaced by "couldn't check" (TD-266 DE-3). A 409 on the roster
      // ("no account") is an answer, not a failure.
      if (!a || (a.kind === 'unknown' && a.why !== 'no-tenant')){
        // the list itself DID answer (none, or 403): a last fact of 'has' is no longer true, so it is not kept — the
        // board says "couldn't check" and the figures are read again, rather than standing on companies she lost
        if (STATE.access && STATE.access.kind === 'has'){ settleAccess(false, a || { kind:'unknown', mayCreate:false, why:'roster-unread' }); return; }
        unreadAccess(a); return;
      }
      settleAccess(boardOffersCreate(a, r), a);
    };
    if (window.flAccess && flAccess.classify) return flAccess.classify(r).then(done, () => done(null));
    else done(null);
  }).catch(()=>{});
}
// A read that said nothing (the list failed; or the roster failed or ran past its limit, DE-3). On the first read, what
// is known is said: nothing, or "couldn't check". On a
// re-read the last fact stands — a read that said nothing does not wipe what is said — EXCEPT an offer to create: the
// account may have stopped being empty meanwhile (another owner filed its first company), so the card, the setup entry
// and the TARS step go, with "couldn't check", until a read answers again (TD-266 DE-2).
function unreadAccess(a){
  if (!STATE.access){ settleAccess(false, a); return; }
  if (STATE.access.mayCreate) settleAccess(false, { kind:'unknown', mayCreate:false, why:'reread-failed' });
}
// Who is offered "Create your first company" on the board. a = the access fact (null when it could not be read).
// Only someone who may create the account's first company: a person who was simply not given access is never offered
// one (FL would accept it from any owner and file it beside the companies she cannot see). Without the fact, never a
// member (FL refuses her outright: 403). Without the fact at all (shared/fl-access.js did not load), nothing is offered.
function boardOffersCreate(a, r){ return !!(a && a.mayCreate); }
// The board's copy of the access fact; redraws only when what it shows would change.
function settleAccess(isNew, a){
  const before = accessNote();
  // !! so the initial undefined doesn't force a redundant full home re-render for granted users
  const flipped = !!STATE.newOperator !== isNew;
  STATE.newOperator = isNew; STATE.access = a; STATE.accessKind = a ? a.kind : null;
  if (flipped || accessNote() !== before) renderHome();
  try { window.dispatchEvent(new CustomEvent('tcc:access', { detail: a })); } catch (e) {}   // for anything else on the board that depends on it
}
// What the board says about a person's companies, above the areas.
function accessNote(){
  const w = accessWords(STATE.access);
  if (!w) return '';
  return '<section class="grp" id="access-note" style="border:1.5px solid var(--line,#2a3446);border-radius:12px;padding:14px 18px;margin-bottom:14px">'+
    '<div style="font-size:15px;font-weight:800;margin-bottom:4px">'+esc(w.head)+'</div>'+
    '<div class="note">'+esc(w.body)+'</div></section>';
}
// Which of two different things "no company" means, in words a person can act on. "None exist" means set it up;
// "you were not given any" means ask whoever runs the account. Only what the access fact supports is said.
function accessWords(a){
  if (!a) return null;
  if (a.kind === 'none') return { head:'You don’t have access to any companies yet.',
    body:'Ask the owner of this account to give you access.' };
  if (a.kind === 'unknown' && a.why === 'no-tenant') return { head:'Your sign-in isn’t linked to an account yet.',
    body:'Ask the owner of this account to give you access.' };
  if (a.kind === 'unknown') return { head:'We couldn’t check which companies you can see just now.',
    body:'Nothing is offered until we can. Reload this page to try again.' };
  return null;   // 'has', 'empty' (the create card says it), 'signed-out' (the sign-in says it)
}
window.accessSentence = a => { const w = accessWords(a); return w ? esc(w.head)+' '+esc(w.body) : ''; };

function newOperatorCard(){
  const inSty = 'background:#0f1520;border:1.5px solid #2a3446;color:var(--txt,#e5e7eb);border-radius:8px;'+
                'padding:9px 11px;font-size:13px;font-family:inherit;min-width:210px';
  return '<section class="grp" id="newop-card" style="border:1.5px solid var(--accent,#10b981);'+
      'border-radius:12px;padding:16px 18px;margin-bottom:14px">'+
    '<div style="font-size:16px;font-weight:800;margin-bottom:4px">🏢 Create your first company</div>'+
    '<div class="note" style="margin-bottom:12px">Welcome! Your account is live, but it has no companies yet. '+
      'Add your first one below — <b>you own it</b>, and the whole board builds from there. '+
      'Prefer a guided walk-through? <a href="./onboarding/" style="color:var(--accent,#10b981)">Get set up →</a></div>'+
    '<div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end">'+
      '<label style="display:flex;flex-direction:column;gap:4px;font-size:11.5px;font-weight:600">LEGAL NAME'+
        '<input id="newop-name" placeholder="e.g. MY COMPANY LLC" style="'+inSty+'"></label>'+
      '<label style="display:flex;flex-direction:column;gap:4px;font-size:11.5px;font-weight:600">SHORT CODE'+
        '<input id="newop-code" placeholder="auto-suggested" style="'+inSty+';min-width:130px"></label>'+
      '<button type="button" id="newop-create" style="background:var(--accent,#10b981);color:#04110b;'+
        'border:none;border-radius:8px;padding:10px 18px;font-size:13px;font-weight:800;cursor:pointer;'+
        'font-family:inherit">Create company</button>'+
    '</div>'+
    '<div class="note" style="margin-top:6px">The short code is the company’s permanent key. It’s suggested from the name — correct it here before you create.</div>'+
    '<div id="newop-msg" class="note" style="min-height:16px;margin-top:8px"></div></section>';
}

// The card was drawn under an earlier answer. At the click the fact is read again, for the session that will be sent:
// a different person signed in meanwhile, or a company that appeared in the account, means nothing is created here.
let newopGatePassed = false;
function newOperatorCreate(){
  const off = offlineRefusal();
  if (off){ const m = $('newop-msg'); if (m) m.innerHTML = '<b style="color:#ef4444">'+esc(off)+'</b>'; return; }   // refused before anything is sent; her entries stay
  if (!newopGatePassed){
    const btn0 = $('newop-create'), msg0 = $('newop-msg');
    if (btn0) btn0.disabled = true;
    if (msg0) msg0.textContent = 'Checking…';   // said while the fact is read; the read ends within its limit, so the button comes back (TD-266 R1A1-2)
    const gate = (window.flAccess && flAccess.mayCreateNow) ? flAccess.mayCreateNow('first') : Promise.resolve({ ok:false, a:null });
    gate.then(g => {
      if (btn0) btn0.disabled = false;
      if (g.ok){ newopGatePassed = true; try { newOperatorCreate(); } finally { newopGatePassed = false; } return; }
      if (g.a && g.a.kind === 'signed-out'){   // her session ended under the card: say so, and keep the card — her entries are still here (TD-266 R1A1-1)
        if (msg0) msg0.innerHTML = '<b style="color:#ef4444">'+esc('Your session ended — sign in again; nothing was saved.')+'</b>';
        return;
      }
      if (g.a && g.a.kind === 'unknown' && g.a.why !== 'no-tenant'){   // could not be checked (a failed or slow read): keep the card and her entries, as Entities and Get set up do
        if (msg0) msg0.innerHTML = '<b style="color:#ef4444">'+esc('Nothing was saved — your access couldn’t be checked just now. Try again in a moment.')+'</b>';
        return;
      }
      if (msg0) msg0.innerHTML = '<b style="color:#ef4444">'+((typeof window.accessSentence === 'function' && window.accessSentence(g.a)) || 'Creating a company isn’t open to your account here.')+'</b>';
      settleAccess(false, g.a);   // the card goes: what the board says now follows the fresh answer
    });
    return;
  }
  const name = ($('newop-name').value||'').trim(), code = ($('newop-code').value||'').trim();
  const msg = $('newop-msg'), btn = $('newop-create');
  if (!name || !code){ msg.innerHTML = '<b style="color:#ef4444">Name and code are both required.</b>'; return; }
  btn.disabled = true; msg.textContent = 'Creating…';
  // the card asks no bank: blank stays blank (sent as '', since the server fills in its own default
  // for a missing field), never a guessed bank (PG4)
  flApi.callX('POST', '/api/entities', { code: code, name: name, legal_form: 'LLC', primary_bank: '' })
    .then(r => {
      btn.disabled = false;
      if (!r.ok){
        // Honest per-status copy — a policy refusal is never blamed on the network, and vice versa.
        const why = r.status === 409 ? 'That code already exists — pick another.'
          : r.status === 403 ? esc((r.data && r.data.detail) || 'That code prefix is reserved — pick another.')
          : r.status === 422 ? 'Check the fields — name and code are required.'
          : r.status ? 'Create failed (HTTP '+r.status+') — try again.'
          : 'Service unreachable — nothing was saved; your entries are still here, retry in a moment.';
        msg.innerHTML = '<b style="color:#ef4444">'+why+'</b>';
        return;
      }
      msg.innerHTML = '<b style="color:var(--accent,#10b981)">✓ '+esc(r.data.name||name)+' created — you own it.</b> Opening your board…';
      setTimeout(() => { STATE.newOperator = false; renderHome(); fetchAll(); }, 900);
    });
}

// Delegated (survives every home re-render): create click + code auto-suggest from the name.
document.addEventListener('click', e => {
  if (e.target && e.target.id === 'newop-create') newOperatorCreate();
});
document.addEventListener('input', e => {
  if (!e.target) return;
  if (e.target.id === 'newop-code') e.target.dataset.touched = e.target.value.trim() ? '1' : '';
  if (e.target.id === 'newop-name'){
    const c = $('newop-code');
    if (c && !c.dataset.touched){
      c.value = e.target.value.toUpperCase().replace(/\b(LLC|INC|L\.L\.C\.|CORP)\b\.?/g,'')
        .replace(/[^A-Z0-9]+/g,'_').replace(/^_+|_+$/g,'').slice(0,12);
    }
  }
});

function renderHome(){
  if (fieldHomeOn()){ renderFieldHome(); return; }   // W3-10: the single-purpose field home (demo Field role, or a member's own choice)
  const groups = STATE.registry.groups || [];
  const collapsed = collapsedSet();
  let html = '';
  if (STATE.newOperator) html += newOperatorCard();   // first-run: create form, never "read-only"

  html += accessNote();
  html += memberAccessStrip();                        // W3-10: a member sees which companies their figures cover
  let firstCard = true;
  const locked = !boardUnlocked();      // Phase 2: locked until explored or setup-complete
  const LIVE_AREA = 'admin';            // only Administration is live until setup completes
  groups.forEach(grp => {
    const ls = layersInGroup(grp.id);
    if (!ls.length) return;
    const gs = groupStyle(grp.id);
    const ico = gs.ico ? '<span class="grp-ico" aria-hidden="true">'+gs.ico+'</span>' : '';

    // Phase 3 progressive unlock: an area is LIVE when the board's unlocked, when it's the always-live
    // Administration area, or when this specific area has been activated (manual OR via TARS) — both
    // modes set areas.<group>.active in the account's board_setup (TD-262). A dormant area is greyed but CLICKABLE: it opens "Set up [area]".
    const areaLive = !locked || grp.id === LIVE_AREA || areaActive(grp.id);
    if (!areaLive){
      html += '<section class="grp grp-locked" data-group="'+esc(grp.id)+'">'+
        '<button type="button" class="grp-head grp-setup-open" data-setup-area="'+esc(grp.id)+'">'+
          '<span class="grp-toggle-locked">'+ico+
            '<span class="grp-label">'+esc(grp.label||grp.id)+'</span>'+
            '<span class="grp-lock"><span aria-hidden="true">🔒</span> click to set up</span>'+
          '</span></button></section>';
      return;
    }

    let body;
    const adminPartial = locked && grp.id === LIVE_AREA && !areaActive('admin');
    if (adminPartial){
      // First-run Admin: the source-of-truth tiles whose data the Document Navigator already shows
      // live (Personal Info / Accounts / Loans / Vendors) are reachable alongside it (TD-108 — the
      // Navigator showed the data while its edit tiles read "set up to unlock", which was backwards);
      // the rest stay locked until Admin is activated (manual or TARS).
      const ADMIN_LIVE = ['document-navigator', 'personal-information', 'accounts-banking',
                          'loans-lenders', 'vendors-professionals', 'feedback'];
      body = '<div class="gridA">'+ls.map(l => ADMIN_LIVE.indexOf(l.id) >= 0 ? artTile(l) : lockedTile(l)).join('')+'</div>';
    }
    else if (grp.id === 'brief')       body = renderBriefGroup(ls);
    else if (grp.id === 'market')      body = renderMarketGroup(ls);
    else if (grp.render === 'card')  { body = renderCardGroup(ls, firstCard); firstCard = false; }
    else {                             // glance (overview): data tiles as value tiles, static tiles as cards
      const dataT = ls.filter(l => !isCardTile(l));
      const cardT = ls.filter(l =>  isCardTile(l));
      body = '<div class="grid2">'+dataT.map(tileShell).join('')+'</div>';
      if (cardT.length) body += '<div class="gridA" style="margin-top:12px">'+cardT.map(artTile).join('')+'</div>';
    }
    // Per-area employee strip (hireable areas only) — shows hire/skip state + opens the setup panel.
    const emp = areaEmployee(grp.id);
    if (emp && !emp.always && !adminPartial && !isDemoAccount() && STATE.role !== 'member'){   // hiring is the owner's (server: owner-only)
      const h = areaHire(grp.id);
      // W3-10: who answers in this area, said plainly — a hired lead proposes and waits for your OK; otherwise TARS answers
      const st = h==='hire' ? '<span class="emp-on"><span aria-hidden="true">🤝</span> '+esc(emp.name)+' hired · proposes, you approve</span>'
               : h==='skip' ? '<span class="emp-off">'+esc(emp.name)+' not hired (manual) — TARS answers for this area</span>'
               :              '<span class="emp-q">'+esc(emp.name)+' not hired — TARS answers for this area</span>';
      const ek = employeeKey(grp.id);
      const appr = ek ? '<span class="appr-emp badge b-yellow" data-appr-emp="'+esc(ek)+'" style="display:none;margin-left:6px"></span>' : '';
      body = '<div class="area-emp">'+st+appr+'<button type="button" class="area-emp-btn" data-setup-area="'+esc(grp.id)+'"><span aria-hidden="true">⚙</span> Set up / employee</button></div>'+body;
    }
    const isCol = locked ? false : collapsed.has(grp.id);
    const styleAttr = gs.a ? ' style="--ga:'+gs.a+';--gabg:'+gs.bg+'"' : '';
    // W6-09: the toggle states whether its section is open (aria-expanded) and which body it opens (aria-controls)
    html += '<section class="grp'+(isCol?' collapsed':'')+'" data-group="'+esc(grp.id)+'"'+styleAttr+'>'+
      '<div class="grp-head">'+
        '<button type="button" class="grp-toggle" data-grp="'+esc(grp.id)+'" aria-expanded="'+(!isCol)+'" aria-controls="grp-body-'+esc(grp.id)+'">'+
          ico+'<span class="grp-label">'+esc(grp.label||grp.id)+'</span><span class="grp-chev" aria-hidden="true">▾</span>'+
        '</button>'+
        '<span class="grp-srcs" data-srcgrp="'+esc(grp.id)+'">'+groupChipsInner(grp.id)+'</span>'+
      '</div>'+
      '<div class="grp-body" id="grp-body-'+esc(grp.id)+'">'+body+'</div></section>';
  });
  $('home').innerHTML = html;
  // initial paint of data-bound tiles (skeleton → fills when data lands)
  refreshDataTiles();
  bindTileClicks();
  bindSetupClicks();
  bindMarketPicker();
  bindGroupHeaders();
  bindBrief();
  loadBriefEmail();
  paintApprovals();
  paintShell();
}

/* ── the frame (shared/fl-shell.js): the side menu, one area at a time, the gauges and charts ── */
const SHELL_NAMES = { market:'Market & Deals', portfolio:'Portfolio', financial:'Financial', build:'Build & Maintain', legal:'Legal', it:'Website & Marketing', admin:'Administration' };
const RENT_ROUTE = '/api/rent-roll';
function paintShell(){
  if (window.flShell) flShell.paint();
  if (window.Agents && Agents.autoDock) Agents.autoDock(cardSignedIn() && !fieldHomeOn(), areaLead(window.flShell ? flShell.area() : ''));
  placeDrop();
}
// One drop box for the whole board. It is moved, never redrawn, so a batch keeps going while the person looks around:
// at the top of the board, or at the top of the open tile. Document Navigator and Sign have their own at the top.
const OWN_DROP = ['document-navigator', 'sign'];
let dropBox = null, dropWho = '';
function placeDrop(){
  const home = $('drophome'); if (!home || !window.FLQuinn) return;
  const who = cardSignedIn() && !fieldHomeOn() && visibleLayers().some(l => l.id === 'document-navigator') ? accessSignature() + '|' + ((STATE.user || {}).email || '') : '';
  if (who !== dropWho){
    dropWho = who; if (dropBox) dropBox.remove(); dropBox = null;
    if (who){
      dropBox = document.createElement('div'); dropBox.className = 'dropzone';
      FLQuinn.mount(dropBox, { boxOnly:true, onReview: () => openLayer('document-navigator'), onRead: () => loadApprovals() });
    }
  }
  if (!dropBox) return;
  const slot = $('ov').classList.contains('on') ? document.getElementById('droptile') : null;
  const host = slot || home;
  if (dropBox.parentNode !== host) host.appendChild(dropBox);
}
// A file let go beside the box would make the browser leave the board; it goes to the box instead.
['dragover', 'drop'].forEach(t => document.addEventListener(t, e => {
  const dt = e.dataTransfer; if (e.defaultPrevented || !dt || Array.prototype.indexOf.call(dt.types || [], 'Files') < 0) return;
  e.preventDefault();
  const box = t === 'drop' && dropBox && dropBox.querySelector('#q_drop');
  if (box) box.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, cancelable: true }));
}));
// A tile needs action when its own figure says so: something late, past its date, urgent, or over a limit.
function tileNeeds(l){
  if (isSummaryCard(l)) return cardFigure(l).tone === 'bad';
  return l.id === 'capital-rules' && ['ltv','dscr','liquidity','per_door'].some(k => (((STATE.data.fl||{}).capital_rules||{})[k]||{}).status === 'RED');
}
function areaLead(id){
  const all = id ? layersInGroup(id).filter(l => l.employee) : [], l = all.find(x => x.section_lead === id) || all[0];
  return l ? chipLayer(l) : null;
}
// Only what the board has read already; a route is asked for only when this person has its tile.
function shellData(){
  const seen = visibleLayers(), has = id => seen.some(l => l.id === id);
  const fl = STATE.data.fl || {}, live = cardSignedIn();
  const rent = live && has('rent-roll') ? cardState(RENT_ROUTE) : null, facts = live && has('portfolio-facts') ? cardState(FACTS_ROUTE) : null;
  return {
    on: !fieldHomeOn(), figures: STATE.status.fl, rules: fl.capital_rules, trend: fl.trend_12_weeks,
    rulesShown: live && has('capital-rules'), rentShown: !!rent, factsShown: !!facts,
    rent: rent ? (rent.status === 'ok' ? rent.data : rent.status === 'pending' ? null : {}) : {},
    facts: facts && facts.status === 'ok' ? facts.data : [], factsState: facts ? facts.status : '',
    homeNeeds: ['brief','overview'].reduce((n, g) => n + layersInGroup(g).filter(tileNeeds).length, 0), calendar: has('calendar'), papers: has('document-navigator'),
    groups: (STATE.registry.groups || []).filter(g => g.id !== 'brief' && g.id !== 'overview' && layersInGroup(g.id).length).map(g => {
      const open = boardUnlocked() || g.id === 'admin' || areaActive(g.id);
      return { id:g.id, label:SHELL_NAMES[g.id] || g.label, lead:(areaEmployee(g.id) || {}).name || '', open: open,
               needs: open ? layersInGroup(g.id).filter(tileNeeds).length : 0 };
    })
  };
}

/* ── Daily Brief "EMAIL" section (Google connector) — AI-ranked important unread + threads
   awaiting the operator's reply, top ~5, click-through to Gmail. Skim on the brief, act in
   Admin. Honest states: not signed in / not connected -> section stays empty; ranking or
   Gmail trouble -> a plain one-line note, never an unranked list dressed up as ranked. ── */
let _briefEmailBusy = false;
let _briefEmailCache = null;   // {at, html} — a home re-render inside the TTL reuses the last
const _BRIEF_EMAIL_TTL_MS = 5 * 60 * 1000;  // result instead of re-firing a live Opus ranking
function loadBriefEmail(){
  const box = document.getElementById('brief-email');
  if (!box || _briefEmailBusy) return;
  if (!(window.flApi && flApi.authed && flApi.authed() && window.flGoogle)) return;
  if (_briefEmailCache && (Date.now() - _briefEmailCache.at) < _BRIEF_EMAIL_TTL_MS){
    box.innerHTML = _briefEmailCache.html;
    // Only a LIVE-ITEMS render hides the gate note. An empty ("Inbox clear") section does NOT —
    // the note is the only disclosure that the rest of the brief (ops/attention feeds) isn't wired.
    if (_briefEmailCache.live){
      const gate = document.getElementById('brief-gate-note');
      if (gate) gate.style.display = 'none';
    }
    bindBrief();
    return;
  }
  _briefEmailBusy = true;
  flGoogle.briefEmail().then(r => {
    _briefEmailBusy = false;
    const el = document.getElementById('brief-email');
    if (!el) return;
    if (r && r.ok){
      const items = (r.data && r.data.items) || [];
      if (!items.length){
        // Email is live but empty — keep the gate note visible; hiding it would make the whole
        // (still-unwired) brief read as "live and all-quiet". Narrow the section, not the note.
        el.innerHTML = '<div class="brief-h">✉️ EMAIL</div><div class="src-note" style="margin:2px 2px 8px">Inbox clear — nothing important unread, nothing awaiting your reply.</div>';
        _briefEmailCache = { at: Date.now(), html: el.innerHTML, live: false };
        return;
      }
      // real ranked items are rendering — the "goes live once wired" note would contradict them
      const gate = document.getElementById('brief-gate-note');
      if (gate) gate.style.display = 'none';
      el.innerHTML = '<div class="brief-h">✉️ EMAIL — important + awaiting your reply</div>' +
        items.map(it => {
          const cat = it.category === 'awaiting_reply'
            ? '<span style="font-size:10px;font-weight:800;color:var(--yellow,#fbbf24);border:1px solid #54470f;border-radius:5px;padding:1px 6px;margin-left:6px;white-space:nowrap">OWES REPLY</span>'
            : '<span style="font-size:10px;font-weight:800;color:#60a5fa;border:1px solid #2a4a78;border-radius:5px;padding:1px 6px;margin-left:6px;white-space:nowrap">UNREAD</span>';
          // Build 3: the operator's rule/signal that floated this item (VIP/keyword/starred/important)
          const impMap = { VIP:'#c4b5fd', keyword:'#fbbf24', starred:'#fbbf24', important:'#f87171' };
          const imp = it.importance_badge && impMap[it.importance_badge]
            ? '<span style="font-size:10px;font-weight:800;color:' + impMap[it.importance_badge] + ';border:1px solid currentColor;border-radius:5px;padding:1px 6px;margin-left:6px;white-space:nowrap">' + esc(String(it.importance_badge).toUpperCase()) + '</span>'
            : '';
          return '<div class="brief-item">' +
            '<button type="button" class="bi-head" aria-expanded="false">' +
              '<span class="bi-dot"></span>' +
              '<span class="bi-t">' + esc(it.summary || it.subject || '') + '</span>' + imp + cat +
              '<span class="bi-chev" aria-hidden="true">▾</span>' +
            '</button>' +
            '<div class="bi-body">' +
              '<p><b>' + esc(it.from || '') + '</b> — ' + esc(it.subject || '') +
              (it.reason ? ' <span style="color:var(--mut,#9aa3b2)">(' + esc(it.reason) + ')</span>' : '') + '</p>' +
              '<a href="' + esc(it.link || '#') + '" target="_blank" rel="noopener" class="bi-open" style="display:inline-block;margin-right:8px;background:var(--surf2,#1a1d27);border:1px solid var(--line,#2a2d3a);color:var(--fg,#e8e8ea);border-radius:6px;padding:5px 10px;font-size:12px;font-weight:600;cursor:pointer;text-decoration:none">Open in Gmail ↗</a>' +
              '<button type="button" class="bi-open" data-open="inbox" style="background:var(--surf2,#1a1d27);border:1px solid var(--line,#2a2d3a);color:var(--fg,#e8e8ea);border-radius:6px;padding:5px 10px;font-size:12px;font-weight:600;cursor:pointer">Open Inbox tile</button>' +
            '</div></div>';
        }).join('');
      _briefEmailCache = { at: Date.now(), html: el.innerHTML, live: true };
      bindBrief();
    } else if (r && (r.status === 409 || r.status === 403)){
      // not connected (409) or not this person's mailbox to read (403): the tiles carry the connect
      // path. Cached for the same TTL (TD-158), so a re-render does not ask again every time.
      el.innerHTML = '';
      _briefEmailCache = { at: Date.now(), html: '', live: false };
    } else if (r && (r.status === 502 || r.status === 503)){
      el.innerHTML = '<div class="brief-h">✉️ EMAIL</div><div class="src-note" style="margin:2px 2px 8px">Email section unavailable right now (' + r.status + ') — the Inbox tile still reads your mailbox directly.</div>';
    } else {
      el.innerHTML = '';
    }
  }).catch(() => { _briefEmailBusy = false; });
}

/* ── DAILY BRIEF lasso — bullet items (expand + discuss w/ TARS), a Needs-Attention
   section, and the Punch List + Recurring tiles docked at the bottom. ── */
function renderBriefGroup(ls){
  const ai = STATE.tenant.ai_summary || {};
  const r = STATE.briefRouter || { attn:[], brief:[] };
  // Honesty (TD-135): no item without a source datum. The router reads GET /api/brief (W2-16); the
  // configured ai_summary lines stay behind the tenant switch (ai_summary.live, off as shipped).
  // W2-41: the brief's live condition is the server's answer, not the tenant file: LIVE means signed in
  // AND GET /api/brief answered with at least one feed read ok. ai_summary.live no longer makes the
  // brief live; it only lets an account's own configured lines (tenant.json, empty as shipped) show.
  const signedIn = !!(window.flApi && flApi.authed && flApi.authed());
  const feeds = (r && r.feeds) || {};
  const routerLive = signedIn && !!(r && r.live && Object.keys(feeds).some(k => feeds[k] === 'ok'));
  // The server brief answered and named its feeds, even if none read ok (every feed refused, withheld,
  // not set up or down): the brief IS wired, so the per-feed reasons are drawn, not the gate note.
  const briefAnswered = signedIn && !!(r && r.live && Object.keys(feeds).length);
  let attn = (routerLive ? (r.attn || []) : []).concat(ai.live ? (ai.attention || []) : []);   // routed (red) first, then configured
  let brief = (routerLive ? (r.brief || []) : []).concat(ai.live ? (ai.brief || []) : []);
  // Member scoping (UI only — TD-101): a scoped member only sees brief items routed to a tile they can see.
  if (STATE.role === 'member' && STATE.user && STATE.user.access) {
    const vis = {}; visibleLayers().forEach(l => { vis[l.id] = 1; });
    const ok = it => !it.open || vis[it.open];
    attn = attn.filter(ok); brief = brief.filter(ok);
  }
  let h = '';
  const emerg = attn.filter(it => it.emergency);
  const rest  = attn.filter(it => !it.emergency);
  if (emerg.length){
    h += '<div class="brief-h" style="color:#fff;background:#b91c1c;border-radius:8px;padding:6px 11px;margin:2px 0 7px;font-weight:800;letter-spacing:.04em">🚨 EMERGENCY — DISPATCH NOW</div>' + emerg.map((it,i)=>briefItem(it,'e'+i,true)).join('');
  }
  if (rest.length){
    h += '<div class="brief-h urg">⚠ NEEDS ATTENTION</div>' + rest.map((it,i)=>briefItem(it,'a'+i,true)).join('');
  }
  // Live Email section (Google connector, brief 2026-07-11) — REAL Gmail data, AI-ranked by
  // fl-agent, so it renders independently of the ai_summary.live placeholder gate (TD-135 is
  // about fabricated figures; this is the account's actual mail). Populated async after render.
  h += '<div id="brief-email"></div>';
  if (brief.length) h += '<div class="brief-h">TODAY’S BRIEF</div>' + brief.map((it,i)=>briefItem(it,'b'+i,false)).join('');
  // W2-16: name every feed that did not answer, so a quiet brief is never mistaken for all clear;
  // "Nothing needs you today." only when the server says every feed answered and nothing came back.
  if (briefAnswered){
    const missed = Object.keys(feeds).filter(k => feeds[k] !== 'ok');
    if (missed.length) h += '<div class="src-note brief-feeds" style="margin:8px 2px 4px">'+missed.map(k => esc(briefFeedLine(k, feeds[k]))).join('<br>')+'</div>';
    if (routerLive && r.allClear && !attn.length && !brief.length) h += '<div class="src-note brief-clear" style="margin:8px 2px 4px">Nothing needs you today.</div>';
  }
  // The gate note gets an id so a LIVE async section (the Email section) can hide it — showing
  // "goes live once wired" directly under real ranked mail is a contradiction (2026-07-13 verify).
  if (!briefAnswered && !attn.length && !brief.length) h += '<div class="src-note" id="brief-gate-note" style="margin:8px 2px 4px">'+esc(ai.note||'The daily brief goes live once TARS is wired to your feeds — until then, the tiles below read your live data directly.')+'</div>';
  // Punch List + Recurring docked at the bottom
  if (ls.length) h += '<div class="gridA" style="margin-top:12px">'+ls.map(artTile).join('')+'</div>';
  return h;
}
// One plain line for a Daily Brief feed that did not answer (W2-16 feed statuses).
const BRIEF_FEED_NAMES = { watchlist:'Watchlist', deadlines:'Deadlines', rent:'Rent', work_orders:'Work orders', insurance:'Insurance', drafts:'Drafts waiting for your OK' };
const BRIEF_FEED_WORDS = { refused:'not shared with you', withheld:'figures withheld for your role', not_set_up:'needs a database update that has not been applied yet', down:'couldn’t read this just now' };
function briefFeedLine(key, status){
  return (BRIEF_FEED_NAMES[key] || 'One feed') + ': ' + (BRIEF_FEED_WORDS[status] || 'couldn’t read this just now');
}
function briefItem(it, id, urgent){
  var avStyle='display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;background:var(--purplebg,#1c1830);border:1px solid var(--purpleln,#5b4b8a);color:var(--purple,#b9a7ff);font-size:9px;font-weight:800;margin-right:3px';
  function chip(l){ return l ? '<span class="bi-route" style="margin-left:6px;font-size:11px;color:var(--mut,#9aa3b2);font-weight:700;white-space:nowrap"><span style="'+avStyle+'">'+esc(l.avatar||'?')+'</span>'+esc(l.name)+'</span>' : ''; }
  var routed = chip(it.lead) + chip(it.co);
  var emStyle = it.emergency ? ' style="border-left:3px solid #ef4444;background:rgba(239,68,68,.08);border-radius:6px;padding-left:9px"' : '';
  var openBtn = it.open ? '<button type="button" class="bi-open" data-open="'+esc(it.open)+'" style="margin-right:8px;background:var(--surf2,#1a1d27);border:1px solid var(--line,#2a2d3a);color:var(--fg,#e8e8ea);border-radius:6px;padding:5px 10px;font-size:12px;font-weight:600;cursor:pointer">Open '+esc(it.lead?it.lead.name:it.open)+' ↗</button>' : '';
  // Real tap-to-send affordance for items that carry recipients (e.g. the maintenance EMERGENCY alert).
  // Opens the device SMS/email app prefilled; automated dispatch is the backend lane.
  var alertBtns='';
  if (it.alert && (it.alert.sms || it.alert.email)){
    var _b=encodeURIComponent(it.alert.body||it.t||''), _s=encodeURIComponent(it.alert.subject||it.t||'');
    var _em=!!it.emergency, _base='display:inline-flex;align-items:center;gap:4px;margin-right:8px;border-radius:6px;padding:5px 10px;font-size:12px;font-weight:700;text-decoration:none;';
    var _smsS=_base+(_em?'color:#fff;background:#b91c1c;border:1px solid #ef4444':'color:var(--fg,#e8e8ea);background:var(--surf2,#1a1d27);border:1px solid var(--line,#2a2d3a)');
    var _emlS=_base+(_em?'color:#fff;background:#7f1d1d;border:1px solid #ef4444':'color:var(--fg,#e8e8ea);background:var(--surf2,#1a1d27);border:1px solid var(--line,#2a2d3a)');
    var _lab=_em?' now':'';
    if (it.alert.sms) alertBtns += '<a class="bi-sms" href="sms:'+esc(it.alert.sms)+'?&amp;body='+_b+'" style="'+_smsS+'">📲 Text'+_lab+'</a>';
    if (it.alert.email) alertBtns += '<a class="bi-email" href="mailto:'+esc(it.alert.email)+'?subject='+_s+'&amp;body='+_b+'" style="'+_emlS+'">✉️ Email'+_lab+'</a>';
    alertBtns += '<span style="font-size:10.5px;color:var(--mut,#9aa3b2);margin-right:8px">opens your app, prefilled · auto-dispatch lands with the backend</span>';
  }
  return '<div class="brief-item'+(urgent?' urg':'')+'"'+emStyle+' data-briefkey="'+esc(id)+'">'+
    '<button type="button" class="bi-head" aria-expanded="false">'+
      '<span class="bi-dot"></span>'+
      '<span class="bi-t">'+esc(it.t)+'</span>'+
      routed+
      '<span class="bi-chev" aria-hidden="true">▾</span>'+
    '</button>'+
    '<div class="bi-body">'+
      '<p>'+esc(it.d||'')+'</p>'+
      alertBtns+
      openBtn+
      '<button type="button" class="bi-ask" data-ask="'+esc(it.t)+'">💬 Discuss with TARS</button>'+
    '</div>'+
  '</div>';
}
function bindBrief(){
  document.querySelectorAll('.brief-item .bi-head').forEach(b => {
    if (b.__b) return; b.__b = true;
    b.addEventListener('click', () => { const it = b.closest('.brief-item'); it.classList.toggle('open'); b.setAttribute('aria-expanded', String(it.classList.contains('open'))); });
  });
  document.querySelectorAll('.brief-item .bi-ask').forEach(b => {
    if (b.__b) return; b.__b = true;
    b.addEventListener('click', e => { e.stopPropagation(); askTarsAbout(b.getAttribute('data-ask')); });
  });
  document.querySelectorAll('.brief-item .bi-open').forEach(b => {
    if (b.__b) return; b.__b = true;
    b.addEventListener('click', e => { e.stopPropagation(); var id=b.getAttribute('data-open'); if (id && typeof openLayer==='function') openLayer(id); });
  });
}
function askTarsAbout(topic){
  if (!window.Agents) return;
  Agents.openGlobal();
  const i = $('ginput'), s = $('gsend');
  if (i && s){ i.value = 'About the brief — “'+topic+'”: what do I need to know and what should I do?'; s.click(); }
}

function bindGroupHeaders(){
  document.querySelectorAll('.grp-toggle').forEach(h => {
    if (h.__bound) return; h.__bound = true;
    h.addEventListener('click', () => toggleGroup(h.getAttribute('data-grp')));
  });
}
function toggleGroup(id){
  const sec = document.querySelector('.grp[data-group="'+id+'"]'); if (!sec) return;
  sec.classList.toggle('collapsed');
  const tg = sec.querySelector('.grp-toggle');
  if (tg) tg.setAttribute('aria-expanded', String(!sec.classList.contains('collapsed')));
  const set = collapsedSet();
  if (sec.classList.contains('collapsed')) set.add(id); else set.delete(id);
  try { localStorage.setItem('tcc_collapsed', JSON.stringify([...set])); } catch(e){}
}

// a stable container for each tile so data can refresh it in place.
// (data-tile lives on the inner button rendered by renderTile, not the shell,
//  so a click binds/fires exactly once.)
function tileShell(l){ return '<div id="tile-'+esc(l.id)+'" class="tile-shell"></div>'; }

function renderCardGroup(ls, withCaption){
  const cap = withCaption ? '<div class="empcap">👤 Every layer has an on-call employee — open any tile and tap “Ask” to have it find, answer, or reshape the tile for you.</div>' : '';
  return cap + '<div class="gridA">'+ls.map(artTile).join('')+'</div>';
}

function artTile(l){
  const soon = l.status_rules === 'soon';
  const add  = l.kind === 'add';
  const cls = 'art'+(l.featured?' feat':'')+(soon||add?' disabled':'')+(add?' add':'');
  const corner = soon ? '<span class="soon">SOON</span>' : add ? '<span class="soon">+ ADD</span>' : (l.tier?'<span class="L">'+esc(l.tier)+'</span>':'');
  const step = l.step ? '<span class="stepb">'+esc(l.step)+'</span>' : '';
  // W3-10: the Employees card carries the approval count (filled by paintApprovals; hidden at 0)
  const appr = l.id === 'employees' ? '<span class="badge b-yellow appr-tile" id="appr-tile-employees" style="display:none;margin-left:6px"></span>' : '';
  return '<button type="button" class="'+cls+'" data-tile="'+esc(l.id)+'">'+corner+step+appr+
    '<div class="ico" aria-hidden="true">'+esc(l.icon||'▫')+'</div>'+
    '<div class="nm">'+esc(l.title)+'</div>'+
    '<div class="ds">'+esc(l.desc||'')+'</div>'+
    (isSummaryCard(l) && !soon && !add ? '<div class="ds cfig" id="card-live-'+esc(l.id)+'" data-live="pending" style="margin-top:5px;font-weight:700">'+esc(CARD_WORDS.pending)+'</div>' : '')+
    '</button>';
}

// A greyed, inert tile for the locked first-run board. No data-tile, so bindTileClicks skips it.
function lockedTile(l){
  return '<button type="button" class="art disabled locked-tile" disabled aria-disabled="true">'+
    '<span class="soon" aria-hidden="true">🔒</span>'+
    '<div class="ico" aria-hidden="true">'+esc(l.icon||'▫')+'</div>'+
    '<div class="nm">'+esc(l.title)+'</div>'+
    '<div class="ds">set up to unlock</div></button>';
}

/* ── MARKET group: county picker + market tiles + full-width Portfolio ── */
function renderMarketGroup(ls){
  const portfolio = ls.find(l => l.id === 'portfolio');
  // market-DATA tiles (FRED/REV/CEN/gap) vs DEAL card tiles (static, with employees)
  const dataTiles = ls.filter(l => l.id !== 'portfolio' && !isCardTile(l));
  const dealCards = ls.filter(l => isCardTile(l));
  // State + County/Parish cascade
  const picker = '<div class="pickrow">'+
    '<select class="picker" id="state-picker" aria-label="State"></select>'+
    '<select class="picker" id="county-picker" aria-label="County or parish"></select></div>'+
    '<div class="small muted" id="market-area-note" role="status" style="margin:-4px 2px 8px"></div>'+
    '<div class="small" id="market-area-msg" role="status" style="margin:-4px 2px 8px;color:var(--red,#f87171)"></div>';
  // split market value tiles: first 4 in a grid4, remainder in grid2 (mirrors the visual target)
  const top = dataTiles.slice(0,4), rest = dataTiles.slice(4);
  let h = '<div class="mkt-intro">Your area at a glance — context, not chores. Tap any tile to see what it means.</div>' +
    picker + '<div class="grid4">'+top.map(tileShell).join('')+'</div>';
  if (rest.length) h += '<div class="grid2" style="margin-top:10px">'+rest.map(tileShell).join('')+'</div>';
  // gap explanation note (from the gap layer's note, if present)
  const gap = dataTiles.find(l => l.data && l.data.source==='vacancy_gap');
  if (gap && gap.note) h += '<div class="note" id="market-note"><b>Why two vacancy numbers?</b> '+esc(gap.note)+'</div>';
  // "Information Tiles" — catalog of more market indicators you can add to this lasso
  h += '<button type="button" class="infotiles" data-tile="market-info-catalog">'+
    '<span class="it-l"><span class="it-ico">➕</span><span class="it-tx"><b>Information Tiles</b>'+
    '<span class="it-d">add more market indicators to this section</span></span></span>'+
    '<span class="it-arrow">▸</span></button>';
  // Portfolio (the account's own properties and figures, W2-41) renders full-width under the market tiles
  if (portfolio) h += '<div style="margin-top:12px">'+tileShell(portfolio)+'</div>';
  // Deals — the deal-flow tiles (Finder → Analyzer → Decider) live in this lasso now
  if (dealCards.length) h += '<div class="subhead">DEALS</div><div class="gridA">'+dealCards.map(artTile).join('')+'</div>';
  return h;
}

const STATE_NAMES = { TX:'Texas', LA:'Louisiana', OK:'Oklahoma', AR:'Arkansas', NM:'New Mexico', MS:'Mississippi' };
// W3-10: the picker lists every Census-snapshot county (each carries its place code) plus any Reventure county, by the
// Census name (shared/fl-home-market.js countyOptions). A county with no place code is listed; its API figures say so.
function countyOptions(){ return HM() ? HM().countyOptions(STATE.data.census, STATE.data.reventure) : []; }
function stateOptions(){
  const out = [];
  countyOptions().forEach(o => { if (o.state && out.indexOf(o.state) < 0) out.push(o.state); });
  return out;
}

/* ── the picked county, per person (W3-10, ruling A-1: per person) ──
   Saved through FLState under 'market_area' ({v:1, state, county, fips}; browser copy 'fl_market_area_v1'), so each
   person's county follows them to another browser and two people sharing one browser keep their own. Order: the saved
   choice, then the account's default (config/tenant.json market.default_county), then NO county — the national rates
   still show and the local cards ask the person to pick. Nothing is picked for anyone on a guess. */
const AREA_KEY = 'market_area', AREA_LS = 'fl_market_area_v1';
let AREA;                 // undefined = not read yet (then this person's browser copy); null = nothing saved
let areaSeq = 0;
function HM(){ return window.FLHomeMarket || null; }
function areaClean(v){ return HM() ? HM().areaOk(v) : null; }
function savedArea(){
  if (AREA !== undefined) return AREA;
  let local = null;
  try { local = (window.FLState && FLState.local) ? FLState.local(AREA_LS) : null; } catch(e){ local = null; }
  return areaClean(local);
}
function currentArea(){
  const saved = savedArea();
  if (saved) return saved;
  const def = STATE.tenant && STATE.tenant.market && STATE.tenant.market.default_county;
  if (def){
    const o = countyOptions().find(x => x.key === def);
    if (o) return { v:1, state: o.state || null, county: o.key, fips: o.fips };
  }
  return null;
}
// STATE.area / STATE.county follow the current choice; returns the picked county or null.
function syncArea(){
  const a = currentArea();
  STATE.area = a && a.county ? a : null;
  STATE.county = STATE.area ? STATE.area.county : null;
  return STATE.area;
}
function marketSnaps(){ return { reventure: STATE.data.reventure, census: STATE.data.census }; }
function marketGeo(){ return STATE.area && STATE.area.fips ? STATE.area.fips : 'US'; }
function areaChanged(){
  syncArea();
  if (STATE.registry && $('county-picker')) bindMarketPicker();
  loadMarket();
}
// Read this person's saved county (startApp, and again after a sign-in that keeps the page).
function loadMarketArea(){
  if (!(window.FLState && FLState.load)) return Promise.resolve(null);
  const seq = ++areaSeq;
  return FLState.load(AREA_KEY, AREA_LS).then(r => {
    if (seq !== areaSeq || !r) return r;
    const before = JSON.stringify(currentArea());
    AREA = (r.source === 'server' || r.source === 'local') ? areaClean(r.value) : null;
    if (JSON.stringify(currentArea()) !== before) areaChanged();
    return r;
  }).catch(() => null);
}
// A picker change: shown at once, saved to this person's account, and the figures asked again for the new place.
function setMarketArea(area){
  ++areaSeq;                                         // a read asked before this change never lands over it
  AREA = areaClean(area);
  areaChanged();
  if (!(window.FLState && FLState.saveNow)) return Promise.resolve({ ok:false });
  return FLState.saveNow(AREA_KEY, AREA_LS, AREA).then(r => {
    const m = $('market-area-msg');
    if (m) m.textContent = (r && r.ok) ? '' : boardSignedIn()
      ? 'Your county wasn’t saved to your account just now'+(r && r.status ? ' (the server answered '+r.status+')' : '')+' — it shows here until this page is reloaded.'
      : 'Saved on this browser only — you’re not signed in, so it isn’t on your account.';
    return r;
  }, () => ({ ok:false }));
}
function countyKeyLabel(k){ return String(k || '').split(/[-_]/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' '); }

function bindMarketPicker(){
  const ssel = $('state-picker'), csel = $('county-picker');
  if (!csel) return;
  const opts = countyOptions();
  const area = syncArea(), saved = currentArea();
  const note = $('market-area-note');
  if (!opts.length && !area){
    if (ssel){ ssel.innerHTML='<option>…</option>'; ssel.disabled=true; }
    csel.innerHTML='<option>loading…</option>'; csel.disabled=true;
    if (note) note.textContent = '';
    return;
  }
  const states = stateOptions();
  if (saved && saved.state && states.indexOf(saved.state) < 0) states.push(saved.state);
  const stSel = (saved && saved.state) || (states.length === 1 ? states[0] : '');
  STATE.stateSel = stSel || null;
  if (ssel){
    ssel.disabled = false;
    ssel.innerHTML = (stSel ? '' : '<option value="" selected>Pick a state</option>')+
      states.map(s => '<option value="'+esc(s)+'"'+(s===stSel?' selected':'')+'>'+esc(STATE_NAMES[s]||s)+'</option>').join('');
    ssel.onchange = () => { setMarketArea({ v:1, state: ssel.value || null, county: null, fips: null }); };   // no county is picked for her
  }
  const inState = opts.filter(o => !stSel || !o.state || o.state === stSel);
  const known = area ? opts.find(o => o.key === area.county) : null;
  csel.disabled = false;
  csel.setAttribute('data-opts', String(opts.length));   // refreshDataTiles rebinds when the county list changes
  csel.innerHTML = '<option value=""'+(area ? '' : ' selected')+'>Pick your county</option>'+
    inState.map(o => '<option value="'+esc(o.key)+'"'+(area && o.key===area.county?' selected':'')+'>📍 '+esc(o.label)+'</option>').join('')+
    (area && !known ? '<option value="'+esc(area.county)+'" selected>📍 '+esc(countyKeyLabel(area.county))+' (no market snapshot yet)</option>' : '');
  csel.onchange = () => {
    const k = csel.value;
    if (!k){ setMarketArea({ v:1, state: stSel || null, county: null, fips: null }); return; }
    const o = opts.find(x => x.key === k);
    if (o) setMarketArea({ v:1, state: o.state || stSel || null, county: o.key, fips: o.fips });
  };
  if (note) note.textContent = !area ? 'Pick your county to see local figures. The national rates show either way.'
    : !known ? 'No market snapshot for your area yet — its figures are asked for by its place code.'
    : !area.fips ? 'This county has no place code yet, so its local figures can’t be asked for.' : '';
}

/* ── the market figures (W3-10): GET /api/market/indicators for the picked county's place code, or 'US' with no
   county (the national rates still show). Each ask is numbered: an older answer arriving after a newer ask is dropped. */
let marketSeq = 0;
function loadMarket(){
  syncArea();
  const geo = marketGeo();
  const seq = ++marketSeq;
  const paint = () => { if (STATE.registry && $('home')) refreshDataTiles(); };
  if (!HM() || !(window.flMarket && flMarket.indicators)){
    STATE.market = { seq, geo, r:null, status:'down', byId:{}, why:'not_loaded' }; paint(); return Promise.resolve(null);
  }
  if (!boardSignedIn()){ STATE.market = { seq, geo, r:null, status:'signed_out', byId:{} }; paint(); return Promise.resolve(null); }
  // the same place asked again (REFRESH): its figures stay up until the answer; a new place starts at "Checking…"
  if (!(STATE.market && STATE.market.geo === geo && STATE.market.status === 'ok')){
    STATE.market = { seq, geo, r:null, status:'pending', byId:{} }; paint();
  }
  return new Promise(res => res(flMarket.indicators(geo))).then(r => r, () => ({ ok:false, status:0, data:null })).then(r => {
    if (seq !== marketSeq) return null;
    const expired = !!(window.flApi && flApi.authExpired && flApi.authExpired());
    STATE.market = Object.assign({ seq, r }, HM().marketFrom(r, geo, { authed: boardSignedIn(), expired }));
    paint();
    return r;
  });
}

/* ════════════════════════════════════════════════════════════════
   TILE RENDERERS (read STATE → HTML; called on every data refresh)
   ════════════════════════════════════════════════════════════════ */
function refreshDataTiles(){
  visibleLayers().forEach(l => {
    if (isSummaryCard(l)){ paintCardFigure(l); return; }   // a card's live line, in any group (W2-41)
    if (groupDef(l.group).render === 'card') return;       // plain cards are drawn once
    const el = $('tile-'+l.id); if (!el) return;
    el.innerHTML = renderTile(l);
  });
  // market picker may need (re)populating once data arrives
  // …or when a snapshot landed after it was bound (a saved county binds it early, with an empty list)
  const cp = $('county-picker');
  if (!cp || cp.disabled || cp.getAttribute('data-opts') !== String(countyOptions().length)) bindMarketPicker();
  refreshGroupChips();   // repaint source connection chips as live data lands
  bindTileClicks();
  paintShell();
}

function renderTile(l){
  if (isMarketCard(l)) return tileMarketCard(l);   // W3-10: every market figure card, the gap included
  switch (l.data && l.data.type){
    case 'fl_api':   return l.data.source === 'portfolio' ? tilePortfolio(l) : tileCapitalRules(l);
    case 'json_file':return l.id === 'portfolio' ? tilePortfolio(l) : tileGeneric(l);
    case 'computed': return l.data.source==='system_health' ? tileSystem(l) : tileGeneric(l);
    default:         return tileGeneric(l);
  }
}
// A Market lasso tile backed by a market series (FLHomeMarket.MARKET_SERIES, or the layer's own data.series), or the gap.
function isMarketCard(l){
  if (!l || l.group !== 'market') return false;
  const H = HM();
  if (H) return !!H.seriesFor(l) || H.isGap(l);
  return !!(l.data && (l.data.type === 'json_file' || l.data.source === 'vacancy_gap')) && l.id !== 'portfolio';
}

function badge(cls, txt){ return '<span class="badge '+cls+'">'+esc(txt)+'</span>'; }
function tileOpen(l){ return ' data-tile="'+esc(l.id)+'"'; }
function tileWrap(l, inner, linkable, needs){
  const cls = 'tile'+(linkable?'':' nolink')+(needs?' needs':'')+(l.accent?' accent-'+l.accent:'');
  return '<button type="button" class="'+cls+'"'+tileOpen(l)+'>'+inner+'</button>';
}

/* SYSTEM — a real roll-up (W2-41). The same rows as the System screen it opens
   (layers/system: shared/fl-api-overview.js systemRows, from GET /api/connections/status), plus
   the Capital-Rules read. Worst state wins; a part nobody could check (a section that answered
   "unavailable", or one shown only to the owner) is named as such and never counted as working;
   an optional part that is simply not turned on counts for nothing. The board page does not load
   fl-api-overview.js, so sysScreenRows below mirrors its states exactly (tests/w2_41_home_cards
   compares the two on the same payloads); when a page does load it, its own rows are used. The
   committed market snapshots are not part of it: the System screen has no such row (the Market
   tiles date their own snapshots). No sparkline: there is no series behind this tile to draw. */
const SYS_STALE_BANK_DAYS = 7;   // = fl-api-overview.js STALE_BANK_DAYS
function sysRow(id, name, state, note){ return { id, name, state, note: note || '' }; }
function sysDaysSince(iso, now){   // = fl-api-overview.js daysSince: a bare date is that day, local time
  if (!iso) return null;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(iso)) ? new Date(String(iso) + 'T00:00:00') : new Date(String(iso));
  return isNaN(d.getTime()) ? null : Math.floor((now.getTime() - d.getTime()) / 86400000);
}
function sysUnreadable(sec){ return sec === null || sec === undefined || sec.available === false; }
const SYS_HOST_KEYS = ['anthropic_key_set', 'mail_key_set', 'stripe_webhook_secret_set', 'twilio_platform_set',
  'sms_encryption_key_set', 'sms_signing_key_set', 'google_oauth_set', 'signup_code_set'];
function sysHostState(h){   // = fl-api-overview.js hostRow's state
  let read = 0, missing = 0;
  if (h.stripe_mode === 'none'){ read++; missing++; }
  else if (h.stripe_mode === 'live' || h.stripe_mode === 'test' || h.stripe_mode === 'unknown') read++;
  SYS_HOST_KEYS.forEach(k => { if (h[k] === true) read++; else if (h[k] === false){ read++; missing++; } });
  if (!read) return 'unknown';
  return (missing || h.stripe_mode === 'unknown') ? 'attention' : 'ok';
}
// The System screen's rows (states and names) for one GET /api/connections/status answer.
function sysScreenRows(s, now){
  s = s || {};
  const rows = [];
  const db = s.db, ag = s.agent;
  rows.push(sysRow('db', 'Foundation Layer database', db && db.ok === true ? 'ok' : db && db.ok === false ? 'down' : 'unknown'));
  rows.push(sysRow('agent', 'AI assistant service', !ag || !ag.checked ? 'unknown' : ag.reachable ? 'ok' : 'down'));
  const pl = s.plaid;
  let plState;
  if (sysUnreadable(pl) || !pl.visible) plState = 'unknown';
  else {
    const items = Array.isArray(pl.items) ? pl.items : [];
    if (!items.length) plState = 'attention';
    // RC-3 / ruling A-3: sandbox is test mode and any other env is refused by the server, so neither is 'ok'.
    else plState = (cNum(pl.needs_review) && pl.needs_review) || pl.env ? 'attention' : 'ok';
  }
  rows.push(sysRow('plaid', 'Bank links', plState));
  const tx = s.transactions;
  if (sysUnreadable(tx)) rows.push(sysRow('transactions', 'Bank activity', 'unknown'));
  else {
    const age = sysDaysSince(tx.latest_date, now);
    rows.push(sysRow('transactions', 'Bank activity', age === null || age > SYS_STALE_BANK_DAYS ? 'attention' : 'ok'));
  }
  const g = s.google;
  rows.push(sysRow('google', 'Email and calendar (Google)', sysUnreadable(g) ? 'unknown' : g.connected ? 'ok' : 'off'));
  const t = s.text_tars;
  rows.push(sysRow('text_tars', 'Text-TARS line', sysUnreadable(t) ? 'unknown' : !t.entitled ? 'off' : !t.configured ? 'attention' : 'ok'));
  const d = s.documents;
  rows.push(sysRow('documents', 'Documents', sysUnreadable(d) ? 'unknown' : (cNum(d.count) && d.count) ? 'ok' : 'off'));
  const tm = s.team;
  rows.push(sysRow('team', 'Team', sysUnreadable(tm) || !tm.visible ? 'unknown' : 'ok'));
  const m = s.mail_sender;
  if (m) rows.push(sysRow('mail', 'Email from the board', m.configured && m.sending_on ? 'ok' : 'off'));
  if (s.switches && typeof s.switches === 'object') rows.push(sysRow('switches', 'Features waiting to be turned on', 'off'));
  if (s.host) rows.push(sysRow('host', 'Platform keys', sysHostState(s.host)));
  return rows;
}
function systemRollup(now){
  now = now || new Date();
  const rows = [];
  if (!cardSignedIn()) return { signedOut: true, rows };
  const st = cardState(CONN_ROUTE);
  if (st.status === 'ok' && st.data && typeof st.data === 'object'){
    const screen = (window.flOverview && flOverview.systemRows) ? flOverview.systemRows(st.data, now) : sysScreenRows(st.data, now);
    screen.forEach(r => rows.push(sysRow(r.id, r.name, r.state, r.note)));
  } else if (st.status === 'pending'){
    rows.push(sysRow('server', 'Server check', 'pending'));
  } else {
    rows.push(sysRow('server', 'Server check', st.status === 'down' || st.status === 'missing' ? 'down' : 'unknown', CARD_WORDS[st.status]));
  }
  // the Capital-Rules figures: a refusal is an answer (the source is up) but it is not a green
  const fl = STATE.status.fl;
  rows.push(sysRow('figures', 'Financial figures', fl === 'ok' ? 'ok' : fl === 'down' ? 'down' : fl === 'refused' ? 'unknown' : 'pending'));
  return { signedOut: false, rows };
}
function systemVerdict(r){
  const rows = r.rows, n = s => rows.filter(x => x.state === s);
  const down = n('down'), att = n('attention'), unk = n('unknown'), pend = n('pending'), okN = n('ok').length;
  const names = list => list.map(x => x.name).join(', ');
  const tail = unk.length ? cPlural(unk.length, 'part') + ' can’t be checked from here' : '';
  if (r.signedOut) return { cls:'b-gray', badge:'SIGN IN', big:'Sign in to check', sub:'Sign in to see whether everything behind your board is working.' };
  if (down.length) return { cls:'b-red', badge:'ATTENTION', big: down.length === 1 ? '1 part not working' : down.length + ' parts not working', sub: names(down) + (tail ? ' · ' + tail : '') };
  if (att.length) return { cls:'b-yellow', badge:'HEADS UP', big:'Needs attention', sub: names(att) + (tail ? ' · ' + tail : '') };
  if (pend.length) return { cls:'b-gray', badge:'CHECKING', big:'Checking…', sub: okN ? cPlural(okN, 'part') + ' checked so far' : 'Asking the server' };
  if (!okN) return { cls:'b-gray', badge:'UNKNOWN', big:'Can’t tell yet', sub: tail || 'Nothing could be checked just now' };
  return { cls:'b-green', badge:'WORKING', big:'Everything checked is working', sub: cPlural(okN, 'part') + ' checked' + (tail ? ' · ' + tail : '') };
}
function tileSystem(l){
  const v = systemVerdict(systemRollup());
  const inner =
    '<div class="top"><span class="lbl">SYSTEM</span>'+badge(v.cls, v.badge)+'</div>'+
    '<div class="big">'+esc(v.big)+'</div>'+
    '<div class="sub">'+esc(v.sub)+'</div>';
  return tileWrap(l, inner, !!l.drilldown);
}

/* FINANCIAL HEALTH — FL API (plain-English read of the capital rules) */
const RULE_WORDS = { ltv:'debt to value', dscr:'loan coverage', liquidity:'cash cushion', per_door:'per-door cash flow' };
// How fresh the inputs are, from the payload's own data_freshness (W2-41): never a guess.
function capitalFreshness(fl){
  const f = (fl && fl.data_freshness) || {};
  const bank = (f.bank_sync || {}).last_export;
  const facts = (f.portfolio_facts || {}).last_export;
  return [bank ? 'bank data through ' + niceDay(bank) : 'no bank data yet',
          facts ? 'property figures as of ' + niceDay(facts) : 'no property figures yet'].join(' · ');
}
function tileCapitalRules(l){
  const lbl = esc(l.title || 'FINANCIAL HEALTH');
  const fl = STATE.data.fl;
  if (STATE.status.fl === 'down'){
    const inner = '<div class="top"><span class="lbl">'+lbl+'</span>'+badge('b-red','OFFLINE')+'</div>'+
      '<div class="big muted">Can’t reach it</div><div class="sub">showing last known · never faked</div>';
    return tileWrap(l, inner, !!l.drilldown);
  }
  if (STATE.status.fl === 'refused'){   // FL answered: these figures are not for this account
    const inner = '<div class="top"><span class="lbl">'+lbl+'</span>'+badge('b-gray','NO ACCESS')+'</div>'+
      '<div class="big muted">Not shared with your account</div><div class="sub">Ask the owner of this account for access to these figures.</div>';
    return tileWrap(l, inner, !!l.drilldown);
  }
  if (!fl){ return tileWrap(l, '<div class="top"><span class="lbl">'+lbl+'</span>'+badge('b-gray','…')+'</div><div class="big muted">Checking…</div>', !!l.drilldown); }
  const cr = fl.capital_rules || {};
  const keys = ['ltv','dscr','liquidity','per_door'];
  const statuses = keys.map(k => (cr[k]&&cr[k].status)||'UNKNOWN');
  let bcls, btxt, big;
  // roll-up colour: worst KNOWN status wins. red > yellow > green.
  // white (b-white) only when NOTHING is known yet (all UNKNOWN) = no info given.
  if (statuses.includes('RED')){ bcls='b-red'; btxt='ACTION NEEDED'; big='Needs action'; }
  else if (statuses.includes('YELLOW')){ bcls='b-yellow'; btxt='HEADS UP'; big='Worth a look'; }
  else if (statuses.includes('GREEN')){ bcls='b-green'; btxt='HEALTHY'; big='Healthy'; }
  else { bcls='b-white'; btxt='NO DATA YET'; big='No data yet'; }   // all UNKNOWN → white
  // W2-41: name the rules, in plain words, by what the server said about each
  const named = s => keys.filter((k, i) => statuses[i] === s).map(k => RULE_WORDS[k]);
  const red = named('RED'), yellow = named('YELLOW'), unknown = keys.filter((k, i) => ['RED','YELLOW','GREEN'].indexOf(statuses[i]) < 0).map(k => RULE_WORDS[k]);
  const bits = [];
  if (red.length) bits.push('Needs action: ' + red.join(', '));
  if (yellow.length) bits.push('Worth a look: ' + yellow.join(', '));
  if (unknown.length && unknown.length < keys.length) bits.push('Can’t measure yet: ' + unknown.join(', '));
  let sub = bits.length ? bits.join(' · ')
    : unknown.length === keys.length ? 'Can’t measure any rule yet: ' + unknown.join(', ')
    : 'All four rules in range: ' + keys.map(k => RULE_WORDS[k]).join(', ');
  let stamp = capitalFreshness(fl);
  // nothing known because this person was given no company — not because anything is still being set up
  if (unknown.length === keys.length && STATE.accessKind === 'none'){ btxt='NO ACCESS YET'; big='No companies shared with you'; sub='Figures show here for the companies you’re given access to.'; stamp = ''; }
  const inner = '<div class="top"><span class="lbl">'+lbl+'</span>'+badge(bcls,btxt)+'</div>'+
    '<div class="big">'+esc((red.length ? '! ' : '')+big)+'</div><div class="sub">'+esc(sub)+'</div>'+
    '<div class="stamp">'+esc((stamp ? stamp + ' · ' : '') + 'checked ' + fmtTs(fl.generated_at))+'</div>';
  return tileWrap(l, inner, !!l.drilldown, red.length > 0);
}

/* MARKET cards (W3-10) — the live market API first (GET /api/market/indicators, STATE.market), with its own date and
   stale verdict. The committed snapshot (REVENTURE_LATEST.json / CENSUS_VACANCY_LATEST.json) is shown — labelled
   "snapshot · <date>" with a stale verdict from the series' cadence — only for a series the API answered it has no
   figure for. Every state without a figure says why in words; nothing is a bare number without a date. */
function marketTag(l){
  if (!l.tag) return '';
  const tone = l.tag.tone || 'fyi';
  return '<span class="mtag t-'+esc(tone)+'"><span class="mtdot"></span>'+esc(l.tag.label)+'</span>';
}
function tileMarketCard(l){
  const H = HM();
  const gap = H ? H.isGap(l) : false;
  const st = !H ? null : gap ? H.gapState(STATE.market, marketSnaps(), STATE.area) : H.cardState(l, STATE.market, marketSnaps(), STATE.area);
  // the pill names where the drawn figure came from (a Census figure is CEN even on a REV tile); else the tile's tag
  const stag = (st && (st.kind === 'api' || st.kind === 'snapshot') && st.tag) || l.source_tag || '';
  const tagCls = { REV:'src-rev', CEN:'src-cen', FRED:'src-fred' }[stag] || 'src-rev';
  const pill = stag ? '<span class="srcpill '+tagCls+'">'+esc(stag)+'</span>' : '';
  const top = (extra) => '<div class="top"><span class="lbl">'+esc(l.title)+'</span>'+pill+(extra || '')+'</div>';
  if (!H) return tileWrap(l, top()+'<div class="big muted">—</div><div class="mean mkt-words" data-mkt="not_loaded">'+esc('Market figures aren’t loaded on this page')+'</div>', !!l.drilldown);
  if (st.kind === 'api' || st.kind === 'snapshot'){
    const stale = st.stale ? ' '+badge('b-yellow', 'STALE') : '';
    const asOf = '<div class="stamp mkt-asof" data-mkt="'+esc(st.kind)+'">'+esc(st.asOf + (st.label ? ' · ' + st.label : ''))+'</div>';
    const suspect = st.suspect ? '<div class="sub mkt-suspect">check flagged — this figure failed one of its own checks</div>' : '';
    return tileWrap(l, top(stale)+
      '<div class="big"'+(gap ? ' style="color:var(--teal)"' : '')+'>'+esc(H.valueText(st))+'</div>'+asOf+suspect+
      '<div class="mean">'+esc(l.plain || '')+'</div>'+marketTag(l), !!l.drilldown);
  }
  // no figure, no verdict: the calm tag would otherwise sit next to "—" (PG12)
  return tileWrap(l, top()+'<div class="big muted">—</div><div class="mean mkt-words" data-mkt="'+esc(st.kind)+'">'+esc(st.words)+'</div>', !!l.drilldown);
}

/* PORTFOLIO — the account's own properties and portfolio facts (W2-41). Properties and doors come
   from GET /api/properties (doors = the units recorded on each property; the facts' door counts
   only when no property has units); the value is the sum of the asset values in GET
   /api/portfolio-facts. No cash flow or cap rate is shown: nothing here measures them. A value
   the server will not share with this person (403) says so; a missing figure is "not entered". */
function portfolioFigures(props, facts){
  const out = { properties: null, doors: null, doorsPartial: false, value: null, valuePartial: false, factsAsOf: '' };
  if (Array.isArray(props)){
    out.properties = props.length;
    const known = props.filter(p => p && cNum(p.units));
    if (known.length){ out.doors = known.reduce((s, p) => s + p.units, 0); out.doorsPartial = known.length < props.length; }
  }
  if (Array.isArray(facts)){
    if (out.doors === null){
      const fd = facts.filter(f => f && cNum(f.door_count));
      if (fd.length){ out.doors = fd.reduce((s, f) => s + f.door_count, 0); out.doorsPartial = fd.length < facts.length; }
    }
    const fv = facts.filter(f => f && cNum(f.asset_value));
    if (fv.length){ out.value = fv.reduce((s, f) => s + f.asset_value, 0); out.valuePartial = fv.length < facts.length; }
    facts.forEach(f => { const d = f && dayOf(f.as_of_date); if (d && d > out.factsAsOf) out.factsAsOf = d; });
  }
  return out;
}
function tilePortfolio(l){
  const lbl = '<span class="lbl" style="color:var(--green)">'+esc(l.title || 'PORTFOLIO')+'</span>';
  const shell = (right, body) => '<button type="button" class="tile accent-green"'+tileOpen(l)+' style="width:100%">'+
    '<div class="top">'+lbl+right+'</div>'+body+'</button>';
  const note = (t, sub) => '<div class="big muted" style="margin-top:6px">'+esc(t)+'</div>'+(sub ? '<div class="sub">'+esc(sub)+'</div>' : '');
  if (!cardSignedIn()) return shell('', note('Sign in to see your properties'));
  const ps = cardState(PROPS_ROUTE), fs = cardState(FACTS_ROUTE);
  if (ps.status === 'pending') return shell(badge('b-gray','…'), note('Checking…'));
  if (ps.status !== 'ok') return shell(badge('b-gray', ps.status === 'refused' ? 'NO ACCESS' : 'UNAVAILABLE'), note(CARD_WORDS[ps.status] || CARD_WORDS.down));
  const f = portfolioFigures(ps.data, fs.status === 'ok' ? fs.data : null);
  if (f.properties === null) return shell('', note(CARD_WORDS.down));
  if (!f.properties) return shell('', note('No properties yet', 'Add your first property in the Property File.'));
  const valueBig = fs.status === 'ok' && f.value !== null ? fmtMoney(f.value) : '—';
  const valueSub = fs.status === 'ok' ? (f.value === null ? 'VALUE · not entered' : 'VALUE' + (f.valuePartial ? ' · some missing' : ''))
    : fs.status === 'pending' ? 'VALUE · checking' : fs.status === 'refused' ? 'VALUE · not shared with you' : 'VALUE · couldn’t read';
  const stamp = fs.status === 'ok' && f.factsAsOf ? '<span class="stamp">figures as of '+esc(niceDay(f.factsAsOf))+'</span>' : '';
  const cell = (big, sub) => '<div><div class="big">'+esc(big)+'</div><div class="sub">'+esc(sub)+'</div></div>';
  return shell(stamp,
    '<div style="display:flex; gap:26px; margin:6px 0 2px">'+
    cell(String(f.properties), 'PROPERTIES')+
    cell(f.doors === null ? '—' : String(f.doors), f.doors === null ? 'DOORS · not entered' : 'DOORS' + (f.doorsPartial ? ' · some missing' : ''))+
    cell(valueBig, valueSub)+'</div>');
}

function tileGeneric(l){
  return tileWrap(l, '<div class="top"><span class="lbl">'+esc(l.title)+'</span></div><div class="big muted">—</div>', !!l.drilldown);
}

/* ════════════════════════════════════════════════════════════════
   HOME CARD FIGURES (W2-41) — one live line on each home card.
   A card whose registry entry says data.type 'fl_summary' names the API route its own tile
   already reads (data.route) and how to sum it up (data.summary). The board reads each route
   once (shared between cards, the System tile and the Portfolio tile), at most a few at a time,
   keeps the answer for a short while, and paints the line from that answer. Every figure is a
   count or a sum of what the server sent; a read that was refused, failed, or needs a database
   update says so in plain words, never a made-up number. Money the server withheld stays
   withheld ("amounts hidden for your role"), never $0.
   ════════════════════════════════════════════════════════════════ */
const CARD_TTL_MS = 2 * 60 * 1000;     // a re-render inside this reuses the last answer
const CARD_CONCURRENCY = 4;            // at most this many card reads in flight
const DASH_ROUTE = '/api/dashboard/scoped';   // already read by fetchAll: the card reuses STATE.data.fl
const CONN_ROUTE = '/api/connections/status';
const PROPS_ROUTE = '/api/properties';
const FACTS_ROUTE = '/api/portfolio-facts';
const CARD_ROUTE_RE = /^\/api\/[a-z0-9_\/-]+(\?[a-z0-9_=&-]+)?$/;
STATE.cards = {};                      // route -> { status, data?, at }
let cardGen = 0, cardActive = 0;
let cardQueue = [], cardInflight = {};

function isSummaryCard(l){ return !!(l && l.data && l.data.type === 'fl_summary'); }
// drawn as a card (artTile), not a value tile: the plain cards and the cards with a live line
function isCardTile(l){ return !!(l && l.data && (l.data.type === 'static' || l.data.type === 'fl_summary')); }
function cardRoute(l){
  const r = l && l.data && l.data.route;
  return (typeof r === 'string' && CARD_ROUTE_RE.test(r)) ? r : null;
}
function cardSignedIn(){ return !!(window.flApi && flApi.callX && flApi.authed && flApi.authed()); }

// What one status-carrying answer means for a card.
function cardAnswer(r){
  const at = Date.now();
  if (r && r.ok) return { status:'ok', data:r.data, at };
  const code = r ? r.status : 0;
  const detail = r && r.data && typeof r.data.detail === 'string' ? r.data.detail : '';
  if (code === 0 && !cardSignedIn()) return { status:'signed_out', at };
  if (code === 401) return { status:'signed_out', at };
  if (code === 403) return { status:'refused', at };
  if (code === 503 && /database update|not been applied|needs_update/i.test(detail)) return { status:'not_set_up', at };
  if (code === 404) return { status:'missing', at };
  return { status:'down', at, code };
}

// The state of one route; asks for it (queued, deduplicated) when it has none or it is old.
function cardState(route){
  if (!cardSignedIn()) return { status:'signed_out' };
  const st = STATE.cards[route];
  const fresh = st && st.status !== 'pending' && (Date.now() - st.at) < CARD_TTL_MS;
  if (!fresh && !cardInflight[route]){
    cardInflight[route] = true;
    cardQueue.push(route);
    if (!st) STATE.cards[route] = { status:'pending', at:Date.now() };
    pumpCards();
  }
  return STATE.cards[route] || { status:'pending' };
}
function pumpCards(){
  while (cardActive < CARD_CONCURRENCY && cardQueue.length){
    const route = cardQueue.shift(), gen = cardGen;
    cardActive++;
    new Promise(res => res(flApi.callX('GET', route)))
      .then(r => r, () => ({ ok:false, status:0, data:null }))
      .then(r => {
        cardActive--;
        if (gen === cardGen){          // an answer from before a reset never lands (TD-266 DE-4)
          delete cardInflight[route];
          STATE.cards[route] = cardAnswer(r);
          refreshDataTiles();
        }
        pumpCards();
      });
  }
}
// Forget every card answer: the access fact changed, or the owner pressed REFRESH.
function resetCardReads(){
  cardGen++;
  cardQueue = []; cardInflight = {};
  STATE.cards = {};
}

const CARD_WORDS = {
  pending: 'Checking…',
  signed_out: 'Sign in to see live figures',
  refused: 'Not shared with your account',
  not_set_up: 'Needs a database update that has not been applied yet',
  missing: 'Not available on the server yet',
  down: 'Couldn’t read this just now'
};

// ── the figures (pure: data in, one line out; null = the answer was not the expected shape) ──
function isoDay(d){
  const x = d || new Date();
  return x.getFullYear() + '-' + String(x.getMonth()+1).padStart(2,'0') + '-' + String(x.getDate()).padStart(2,'0');
}
function addDays(day, n){ const d = new Date(day + 'T12:00:00'); d.setDate(d.getDate() + n); return isoDay(d); }
function dayOf(v){ return (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) ? v.slice(0,10) : null; }
function niceDay(v){
  const d = dayOf(v); if (!d) return '';
  return new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month:'short', day:'numeric', year:'numeric' });
}
function cPlural(n, one, many){ return n + ' ' + (n === 1 ? one : (many || one + 's')); }
function cNum(v){ return typeof v === 'number' && isFinite(v); }
function cLine(parts, tone){ return { text: parts.filter(Boolean).join(' · '), tone: tone || '' }; }
const HIDDEN_MONEY = 'amounts hidden for your role';

const CARD_FIGURES = {
  // a plain count of the rows: data.noun / data.nouns name them. When the route asks for a page of at most
  // limit=N rows and N came back, there may be more: say "N+", never a wrong exact figure (RB-2).
  count(rows, l){
    if (!Array.isArray(rows)) return null;
    const one = (l.data && l.data.noun) || 'item', many = (l.data && l.data.nouns) || one + 's';
    const m = /[?&]limit=(\d+)(?:&|$)/.exec(String((l.data && l.data.route) || ''));
    const cap = m ? Number(m[1]) : 0;
    if (cap > 0 && rows.length >= cap) return cLine([cap + '+ ' + many]);
    return cLine([rows.length ? cPlural(rows.length, one, many) : 'No ' + many + ' yet']);
  },
  // GET /api/team: the people on the team. A removed (disabled) account is still listed by the
  // server but is not a person on the team (team.py _is_disabled: status 'disabled' or active false)
  team(rows){
    if (!Array.isArray(rows)) return null;
    const off = r => r.status === 'disabled' || r.active === false;
    const gone = rows.filter(r => r && off(r)).length;
    const n = rows.filter(r => r && !off(r)).length;
    return cLine([n ? cPlural(n, 'person', 'people') : 'No people yet', gone ? gone + ' removed' : '']);
  },
  // GET /api/punch-tasks
  punch(rows, l, today){
    if (!Array.isArray(rows)) return null;
    const open = rows.filter(r => r && r.status !== 'done');
    if (!open.length) return cLine(['Nothing open']);
    const high = open.filter(r => r.priority === 'high').length;
    const late = open.filter(r => dayOf(r.due_date) && dayOf(r.due_date) < today).length;
    return cLine([open.length + ' open', high ? high + ' high' : '', late ? late + ' overdue' : ''], late ? 'bad' : '');
  },
  // GET /api/work-orders
  work_orders(rows){
    if (!Array.isArray(rows)) return null;
    const open = rows.filter(r => r && r.status !== 'done');
    if (!open.length) return cLine(['No open jobs']);
    const urgent = open.filter(r => r.priority === 'urgent').length;
    return cLine([cPlural(open.length, 'open job'), urgent ? urgent + ' urgent' : ''], urgent ? 'bad' : '');
  },
  // GET /api/deadlines — open = no completed_at
  deadlines(rows, l, today){
    if (!Array.isArray(rows)) return null;
    const open = rows.filter(r => r && !r.completed_at && dayOf(r.due_date));
    const late = open.filter(r => dayOf(r.due_date) < today).length;
    const horizon = addDays(today, 30);
    const soon = open.filter(r => dayOf(r.due_date) >= today && dayOf(r.due_date) <= horizon).length;
    if (!late && !soon) return cLine(['Nothing due in the next 30 days']);
    return cLine([soon ? soon + ' due in 30 days' : '', late ? late + ' overdue' : ''], late ? 'bad' : '');
  },
  // GET /api/watchlist — counts.red / yellow / unknown
  watchlist(d){
    const c = d && d.counts;
    if (!c || !cNum(c.total)) return null;
    if (!c.total) return cLine(['Nothing on the watchlist']);
    return cLine([c.red ? c.red + ' need action' : '', c.yellow ? c.yellow + ' worth a look' : '',
                 c.unknown ? c.unknown + ' can’t be measured yet' : ''], c.red ? 'bad' : c.yellow ? 'warn' : '');
  },
  // GET /api/goals/progress — counts over active goals
  goals(d){
    const c = d && d.counts;
    if (!c || !cNum(c.active)) return null;
    if (!c.active) return cLine(['No active goals']);
    return cLine([cPlural(c.active, 'active goal'), c.on_track ? c.on_track + ' on pace' : '',
                 c.behind ? c.behind + ' behind' : ''], c.behind ? 'warn' : '');
  },
  // GET /api/properties — units are the rentable doors
  properties(rows){
    if (!Array.isArray(rows)) return null;
    if (!rows.length) return cLine(['No properties yet']);
    const known = rows.filter(p => p && cNum(p.units));
    const doors = known.reduce((s, p) => s + p.units, 0);
    return cLine([cPlural(rows.length, 'property', 'properties'),
                 known.length ? cPlural(doors, 'door') + (known.length < rows.length ? ' recorded' : '') : '']);
  },
  // GET /api/rent-roll
  rent_roll(d){
    if (!d || !cNum(d.units_total)) return null;
    if (d.degraded) return cLine([CARD_WORDS.not_set_up]);
    if (!d.units_total) return cLine(['No doors on the rent roll yet']);
    const rows = Array.isArray(d.rows) ? d.rows : [];
    const late = rows.filter(r => r && cNum(r.days_past_due) && r.days_past_due > 0).length;
    const moneyShown = rows.some(r => r && r.amounts_visible !== false);
    return cLine([(cNum(d.units_occupied) ? d.units_occupied : 0) + ' of ' + cPlural(d.units_total, 'door') + ' occupied',
                 moneyShown ? (late ? late + ' behind on rent' : '') : 'rent figures hidden for your role'], late ? 'bad' : '');
  },
  // GET /api/portfolio-facts
  portfolio_facts(rows){
    if (!Array.isArray(rows)) return null;
    if (!rows.length) return cLine(['No property figures entered yet']);
    let newest = '';
    rows.forEach(f => { const d = f && dayOf(f.as_of_date); if (d && d > newest) newest = d; });
    return cLine([cPlural(rows.length, 'company', 'companies') + ' with figures', newest ? 'as of ' + niceDay(newest) : '']);
  },
  // GET /api/dashboard/scoped (read once by fetchAll)
  dashboard(d){
    if (!d || typeof d !== 'object') return null;
    const f = d.data_freshness || {};
    const bank = (f.bank_sync || {}).last_export;
    if (!bank) return cLine(['No bank activity yet']);
    const h = d.headline_metrics || {};
    return cLine([cNum(h.total_noi_ytd) ? 'Net operating income this year ' + fmtMoney(h.total_noi_ytd) : '',
                 'bank data through ' + niceDay(bank)]);
  },
  // GET /api/payables/summary
  payables(d){
    const u = d && d.unpaid;
    if (!u || !cNum(u.count)) return null;
    if (!u.count) return cLine(['Nothing owed']);
    const late = d.overdue && cNum(d.overdue.count) ? d.overdue.count : 0;
    const money = d.amounts_visible === false ? HIDDEN_MONEY
      : cNum(u.total) ? fmtMoney(u.total) + (u.unknown_amount ? ' known' : '') + ' owed' : 'amounts not entered yet';
    return cLine([cPlural(u.count, 'unpaid bill'), late ? late + ' overdue' : '', money], late ? 'bad' : '');
  },
  // GET /api/taxes/summary — the property-tax section
  taxes(d){
    const pt = d && d.property_tax;
    if (!pt || typeof pt !== 'object') return null;
    if (pt.available === false) return cLine(['Property-tax bills: ' + CARD_WORDS.not_set_up.toLowerCase()]);
    if (!cNum(pt.count)) return null;
    if (!pt.count) return cLine(['No property-tax bills due']);
    return cLine([cPlural(pt.count, 'property-tax bill') + ' due', cNum(pt.total) ? fmtMoney(pt.total) + (pt.unknown_amount ? ' known' : '') : '']);
  },
  // GET /api/insurance — renewal_date
  insurance(rows, l, today){
    if (!Array.isArray(rows)) return null;
    if (!rows.length) return cLine(['No policies on file']);
    const horizon = addDays(today, 60);
    const past = rows.filter(p => p && dayOf(p.renewal_date) && dayOf(p.renewal_date) < today).length;
    const soon = rows.filter(p => p && dayOf(p.renewal_date) && dayOf(p.renewal_date) >= today && dayOf(p.renewal_date) <= horizon).length;
    return cLine([cPlural(rows.length, 'policy', 'policies'), soon ? soon + ' renew within 60 days' : '',
                 past ? past + ' past renewal' : ''], past ? 'bad' : soon ? 'warn' : '');
  },
  // GET /api/reserves/summary — totals
  reserves(d){
    const t = d && d.totals;
    if (!t || !cNum(t.rows)) return null;
    if (!t.rows) return cLine(['No reserve items yet']);
    if (d.amounts_visible === false) return cLine([cPlural(t.rows, 'item'), HIDDEN_MONEY]);
    return cLine([cPlural(t.rows, 'item'), cNum(t.shortfall) ? fmtMoney(t.shortfall) + ' still to fund' : '',
                 cNum(t.monthly_set_aside) ? fmtMoney(t.monthly_set_aside) + '/mo to set aside' : '']);
  },
  // GET /api/deals — data.stage picks the deals at that step
  deals(rows, l){
    if (!Array.isArray(rows)) return null;
    const stage = l.data && l.data.stage;
    const n = stage ? rows.filter(r => r && r.stage === stage).length : rows.length;
    return cLine([n ? cPlural(n, 'deal') + ' here' : 'No deals here yet']);
  },
  // GET /api/reno-projects
  reno(rows){
    if (!Array.isArray(rows)) return null;
    if (!rows.length) return cLine(['No projects yet']);
    const by = s => rows.filter(r => r && r.status === s).length;
    const active = by('active'), planned = by('planned'), held = by('on_hold');
    if (!active && !planned && !held) return cLine(['No open projects']);
    return cLine([active ? active + ' active' : '', planned ? planned + ' planned' : '', held ? held + ' on hold' : '']);
  },
  // GET /api/legal-matters — open and pending are not closed
  legal(rows){
    if (!Array.isArray(rows)) return null;
    const open = rows.filter(r => r && (r.status === 'open' || r.status === 'pending')).length;
    return cLine([open ? cPlural(open, 'open matter') : 'No open matters']);
  },
  // GET /api/social — the networks the owner's Buffer account reaches
  social(d){
    if (!d || !Array.isArray(d.networks)) return null;
    const on = d.networks.filter(n => n.accounts.length).length, down = d.networks.filter(n => n.accounts.some(a => !a.working)).length;
    return cLine([on ? on + ' of ' + cPlural(d.networks.length, 'network') + ' connected' : 'None added yet', down ? down + ' disconnected' : ''], down ? 'bad' : '');
  },
  // GET /api/listings
  listings(rows){
    if (!Array.isArray(rows)) return null;
    const pub = rows.filter(r => r && r.status === 'published').length, draft = rows.filter(r => r && r.status === 'draft').length;
    if (!pub && !draft) return cLine(['No listings yet']);
    return cLine([pub ? pub + ' published' : '', draft ? cPlural(draft, 'draft') : '']);
  },
  // GET /api/applicants — still in progress
  applicants(rows){
    if (!Array.isArray(rows)) return null;
    const n = rows.filter(r => r && ['applied', 'screening', 'approved'].indexOf(r.status) >= 0).length;
    return cLine([n ? cPlural(n, 'applicant') + ' in progress' : 'No applicants in progress']);
  },
  // GET /api/compliance — open items, and the ones past due
  compliance(rows, l, today){
    if (!Array.isArray(rows)) return null;
    const open = rows.filter(r => r && r.status === 'open');
    if (!open.length) return cLine(['Nothing open']);
    const late = open.filter(r => dayOf(r.due_date) && dayOf(r.due_date) < today).length;
    return cLine([open.length + ' open', late ? late + ' overdue' : ''], late ? 'bad' : '');
  },
  // GET /api/business-plans
  plans(rows){
    if (!Array.isArray(rows)) return null;
    const active = rows.filter(r => r && r.status === 'active').length, draft = rows.filter(r => r && r.status === 'draft').length;
    if (!active && !draft) return cLine(['No plans yet']);
    return cLine([active ? active + ' active' : '', draft ? cPlural(draft, 'draft') : '']);
  },
  // GET /api/feedback/summary
  feedback(d){
    if (!d || !cNum(d.new) || !cNum(d.triaged)) return null;
    const open = d.new + d.triaged;
    return cLine([open ? cPlural(open, 'open report') : 'No open reports',
                 cNum(d.blockers_open) && d.blockers_open ? d.blockers_open + ' blocking' : ''], d.blockers_open ? 'bad' : '');
  },
  // GET /api/inbox/items?status=open (W4-14) — {ready, items}: messages still to file. On the API 'open' means not filed to any record
  // (filing turns a row 'filed', unfiling turns it back to 'open'), so the line says 'to file'. It is not a
  // mailbox count (the API never reads the mailbox for this). ready:false = patch 074 not applied, never "0". The API
  // answers at most `limit` rows, so a full page says "or more" rather than a number it did not count.
  inbox(d, l){
    if (!d || typeof d !== 'object' || typeof d.ready !== 'boolean' || !Array.isArray(d.items)) return null;
    if (d.ready === false) return cLine([CARD_WORDS.not_set_up]);
    const n = d.items.filter(r => r && r.status === 'open').length;
    const m = /[?&]limit=(\d+)/.exec((l && l.data && l.data.route) || '');
    const full = !!m && d.items.length >= Number(m[1]);
    if (!n) return cLine(['No messages to file']);
    return cLine([(full ? n + ' or more messages' : cPlural(n, 'message')) + ' to file']);
  },
  // GET /api/connections/status — what is linked
  connections(d){
    if (!d || typeof d !== 'object') return null;
    const g = d.google, p = d.plaid, t = d.text_tars;
    const parts = [];
    if (g && g.available !== false) parts.push(g.connected ? 'Google connected' : 'Google not connected');
    if (p && p.available !== false && p.visible && Array.isArray(p.items)) parts.push(p.items.length ? cPlural(p.items.length, 'bank') + ' linked' : 'No bank linked');
    if (t && t.available !== false) parts.push(!t.entitled ? 'Text-TARS not on your plan' : t.configured ? 'Text-TARS ready' : 'Text-TARS number not set up');
    if (!parts.length) return cLine(['Nothing to report for this sign-in']);
    return cLine(parts);
  },
  // GET /api/connections/status — documents.count
  documents(d){
    const s = d && d.documents;
    if (s === undefined) return null;
    if (s === null) return cLine(['This sign-in is not linked to a business account']);
    if (s.available === false) return cLine([s.state === 'needs_update' ? CARD_WORDS.not_set_up : CARD_WORDS.down]);
    if (!cNum(s.count)) return null;
    return cLine([s.count ? cPlural(s.count, 'document') + ' on file' : 'Nothing uploaded yet']);
  },
  // GET /api/connections/status — the server's feature switches
  switches(d){
    if (!d || typeof d !== 'object') return null;
    const sw = d.switches;
    if (!sw || typeof sw !== 'object') return cLine(['The server did not list its feature switches for this sign-in']);
    const names = Object.keys(sw), on = names.filter(k => sw[k] && sw[k].on === true).length;
    return cLine([on + ' of ' + cPlural(names.length, 'feature') + ' switched on']);
  }
};

// One card's line: { text, tone, status } for a registry entry with data.type 'fl_summary'.
function cardFigure(l, now){
  const route = cardRoute(l);
  const fn = CARD_FIGURES[l && l.data && l.data.summary];
  if (!route || !fn) return { text: 'Live figure not set up for this card', tone: '', status: 'config' };
  let st;
  if (route === DASH_ROUTE){       // the Capital-Rules read fetchAll already made
    if (!cardSignedIn()) st = { status:'signed_out' };
    else st = STATE.status.fl === 'ok' ? { status:'ok', data:STATE.data.fl }
            : STATE.status.fl === 'refused' ? { status:'refused' }
            : STATE.status.fl === 'down' ? { status:'down' } : { status:'pending' };
  } else st = cardState(route);
  if (st.status !== 'ok') return { text: CARD_WORDS[st.status] || CARD_WORDS.down, tone: 'muted', status: st.status };
  let out = null;
  try { out = fn(st.data, l, isoDay(now)); } catch (e) { out = null; }
  if (!out || !out.text) return { text: CARD_WORDS.down, tone: 'muted', status: 'bad_shape' };
  return { text: out.text, tone: out.tone, status: 'ok' };
}
const CARD_TONE = { warn:'color:var(--yellow,#fbbf24)', muted:'color:var(--mut,#9aa3b2);font-weight:600' };
function paintCardFigure(l){
  const el = $('card-live-'+l.id); if (!el) return;
  const f = cardFigure(l);
  el.textContent = f.text;
  el.setAttribute('data-live', f.status);
  const needs = f.tone === 'bad', card = el.closest ? el.closest('.art') : null;
  if (needs) el.textContent = '! ' + f.text;      // never color alone
  if (card) card.classList.toggle('needs', needs);
  el.setAttribute('style', 'margin-top:5px;font-weight:700;' + (needs ? '' : CARD_TONE[f.tone] || ''));
}

/* ════════════════════════════════════════════════════════════════
   DATA FETCH — honest states, last-good fallback, graceful absence
   ════════════════════════════════════════════════════════════════ */
// The figure reads carry an order: each ask is numbered and an answer older than the newest ask is dropped, so a
// "Healthy" computed before a revoke never lands after the refusal that followed it (TD-266 DE-4).
let figuresSeq = 0;
let fetchAllRuns = 0;
function fetchAll(opts){
  // Home-card answers are forgotten on every later run (the access fact changed, REFRESH, a token
  // came back): an answer read for the person before must not stay on a card after a revoke. The
  // first run is the board's start, when the cards' first reads are already on their way. The one
  // exception is recheckAccess asking the refused figures again with nothing about the access
  // changed ({keepCards:true}): the card answers stand for their TTL (W2-41 fix round 1, C-3).
  if (fetchAllRuns++ > 0 && !(opts && opts.keepCards)){ resetCardReads(); refreshDataTiles(); }
  // FL API
  const flUrl = (STATE.tenant.data_sources && STATE.tenant.data_sources.fl_api);
  if (flUrl && window.flApi && flApi.call){
    const seq = ++figuresSeq;
    // H5: the Capital-Rules feed is the AUTHED, per-principal /api/dashboard/scoped (was the unauth
    // global /latest, now admin-only). flApi.call carries the JWT; null = no session/error -> down.
    // Status-carrying (callX): a 403 is FL REFUSING this account the figures (a member without the clearance they need),
    // which is a permission answer — never shown as "unreachable" / "offline" / "source down".
    (flApi.callX ? flApi.callX('GET', '/api/dashboard/scoped')
                 : flApi.call('GET', '/api/dashboard/scoped').then(d => ({ ok: !!d, status: d ? 200 : 0, data: d })))
      .then(r=>{ if (seq !== figuresSeq) return;   // a newer ask is out: its answer is the one that lands
        const d = r && r.ok ? r.data : null;
        if(!d && r && r.status === 403 && flApi.authed && flApi.authed()){ STATE.status.fl='refused'; STATE.data.fl=null; refreshDataTiles(); updLiveBar(); announceRefresh(); return; }   // refused: the figures held from before are not hers to read (TARS reads them too)
        if(!d){ syncSignIn();   // no answer because the session is gone? then say that, not "unreachable"
          STATE.status.fl='down'; refreshDataTiles(); updLiveBar(); announceRefresh(); return; }
        STATE.data.fl=d; STATE.status.fl='ok'; try{localStorage.setItem(STATE.lastGoodKey, JSON.stringify({ts:d.generated_at}));}catch(e){} refreshDataTiles(); updLiveBar(); announceRefresh(); })
      .catch(()=>{ if (seq !== figuresSeq) return; STATE.status.fl='down'; refreshDataTiles(); updLiveBar(); announceRefresh(); });
  }
  // W3-10: the market figures come from the market API (GET /api/market/indicators); the board never fetches FRED or
  // Census itself. The two committed snapshots stay as the labelled fallback (and the county list) for a series the API
  // has no figure for yet. (No FRED file is ever produced: TD-136 — the national rates are the API's alone.)
  loadMarket();
  loadSnapshot('./data/REVENTURE_LATEST.json',      d=>STATE.data.reventure=d);
  loadSnapshot('./data/CENSUS_VACANCY_LATEST.json', d=>STATE.data.census=d);
  // The DealCheck snapshot is produced by its scraper skill and committed to data/ when it first runs — it is NOT in
  // the repo. Fetching an absent optional snapshot logs an uncatchable 404 on every board load, so it is not requested
  // until it exists.
  if (window.FL_SNAPSHOTS_DEALCHECK) loadSnapshot('./data/DEALCHECK_PORTFOLIO.json', d=>STATE.data.dealcheck=d);
}
function loadSnapshot(url, set){
  fetch(url, {cache:'no-store'})
    .then(r=>{ if(!r.ok) throw 0; return r.json(); })
    .then(d=>{
      set(d);
      // the county list grew: an account default may now resolve to a place code, which changes what is asked for
      const geo = STATE.market && STATE.market.geo;
      syncArea();
      if (geo && geo !== marketGeo()) loadMarket();
      refreshDataTiles();
    })
    .catch(()=>{ /* absent → tiles already show graceful state */ });
}

// W6-09: the board's one spoken status line (#board-status, role=status, polite). The board itself is not a live region:
// it is redrawn whole on every refresh. Said only at three points: a REFRESH the person pressed has answered (or failed),
// and what the person may see has changed (recheckAccess). Cleared, then set on the next tick, so the same words twice
// are still read out.
let announceSeq = 0;
function announce(text){
  const el = $('board-status'); if (!el) return;
  const n = ++announceSeq;
  el.textContent = '';
  setTimeout(() => { if (n === announceSeq) el.textContent = String(text || ''); }, 30);
}
// Set by forceRefresh: the next figures answer that lands says how the refresh went, once.
let refreshAnnounce = false;
function announceRefresh(){
  if (!refreshAnnounce) return;
  refreshAnnounce = false;
  if (STATE.status.fl === 'ok') announce('Board updated '+(STATE.data.fl ? fmtTs(STATE.data.fl.generated_at) : fmtTs(new Date().toISOString())));
  else { const lbl = $('live-label'); announce(lbl ? lbl.textContent : 'API unreachable'); }   // the same words the ribbon shows
}
function updLiveBar(){
  const live = $('live-wrap');
  const lbl = $('live-label');
  if (STATE.status.fl === 'down'){
    let last='';
    try{ const s=JSON.parse(localStorage.getItem(STATE.lastGoodKey)||'null'); if(s&&s.ts) last=' · last good '+fmtTs(s.ts); }catch(e){}
    if (live) live.classList.add('down');
    if (lbl) lbl.textContent = 'API unreachable'+last;
  } else if (STATE.status.fl === 'ok'){
    if (live) live.classList.remove('down');
    if (lbl) lbl.textContent = 'Live · updated '+ (STATE.data.fl ? fmtTs(STATE.data.fl.generated_at) : fmtTs(new Date().toISOString()));
  } else if (STATE.status.fl === 'refused'){
    if (live) live.classList.remove('down');
    if (lbl) lbl.textContent = 'Live · the figures aren’t shared with your account';
  }
  refreshIdentity();   // a read has just come back: the corner line states the sign-in fact as it is now
}

/* ════════════════════════════════════════════════════════════════
   ROUTING — tap a tile → open the drill-in of the same name
   ════════════════════════════════════════════════════════════════ */
function bindTileClicks(){
  document.querySelectorAll('[data-tile]').forEach(el => {
    if (el.__bound) return; el.__bound = true;
    el.addEventListener('click', () => openLayer(el.getAttribute('data-tile')));
  });
}

function openLayer(id, opts){
  if (id === 'employees'){
    // W3-10: the Employees drill-in (W3-08's layers/employees/, once the registry gives the entry its drilldown);
    // until then the central Employees manager (modal). openEmployeesManager stays for TARS's "Hire or skip" chip.
    const emp = layerById('employees');
    if (emp && emp.drilldown) return openDrill(emp, opts);
    return openEmployeesManager();
  }
  if (id === 'market-info-catalog' || id === 'market-catalog') return openDrillURL('./layers/market-catalog/artifact/index.html','Information Tiles','➕');
  if (id === 'portfolio' && layerById('property-file')) id = 'property-file';   // the Portfolio figures open the properties they count
  const l = layerById(id); if (!l) return;
  if (l.kind === 'add') return openAddLayer();
  if (l.status_rules === 'soon') return openSoon(l);
  if (!l.drilldown) return;                         // glance-only tile (market/system)
  openDrill(l, opts);
}

// open an arbitrary drill-in URL (used by the Market "Information Tiles" catalog)
function openDrillURL(url, title, icon){
  const panel = $('panel');
  STATE.openLayer = null;
  panel.innerHTML =
    '<div class="pbar"><div class="pbar-l"><button class="back" type="button" id="drill-back">← Back</button><div class="ptitle" id="drill-title">'+(icon ? '<span aria-hidden="true">'+esc(icon)+'</span> ' : '')+esc(title)+'</div></div></div>'+
    '<iframe class="drillframe" id="drill-iframe" src="'+esc(url)+'" title="'+esc(title)+'" loading="lazy"></iframe>';
  $('drill-back').onclick = closeDrill;
  showOverlay('ov');
}

function pbar(l){
  return '<div class="pbar"><div class="pbar-l"><button class="back" type="button" id="drill-back">← Back</button>'+
    '<div class="ptitle" id="drill-title">'+(l.icon ? '<span aria-hidden="true">'+esc(l.icon)+'</span> ' : '')+esc(l.title)+'</div></div></div>';
}

// The tiles a person usually needs next, so they can move across without going back to the board.
function goesWith(l){
  const next = window.flShell ? flShell.related(l, visibleLayers()) : [];
  return next.length ? '<div class="goes"><span>Goes with this</span>'+next.map(x => '<button type="button" class="echip" data-goes="'+esc(x.id)+'">'+esc(x.title)+'</button>').join('')+'</div>' : '';
}

// "Explain this" — the Learn & Coach copilot affordance on every tile (§2.7).
// Routes to the Learn & Coach layer so the user can get a plain-English read of
// whatever they're looking at. Omitted on Learn & Coach itself.
function injectExplainThis(panel, l){
  if (l.id === 'learn-coach') return;
  const learn = layerById('learn-coach');
  if (!learn || !Entitlement.isEntitled(learn) || learn.enabled === false) return;
  const bar = panel.querySelector('.pbar'); if (!bar) return;
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'empchip explain-chip';
  b.style.background = 'var(--greenbg)'; b.style.borderColor = 'var(--greenln)'; b.style.color = 'var(--green)';
  b.innerHTML = '💡 Explain this';
  b.title = 'Open Learn & Coach for a plain-English explanation';
  b.addEventListener('click', () => openLayer('learn-coach'));
  bar.appendChild(b);
}

function openDrill(l, opts){
  const panel = $('panel');
  STATE.openLayer = l.id;
  let src = l.drilldown;
  // market-indicator explainer: pass the currently-selected county so it highlights yours
  if (src.indexOf('market-info') > -1 && STATE.county) src += (src.indexOf('?')>-1?'&':'?') + 'c=' + encodeURIComponent(STATE.county);
  // a section of the page to land on (the approval badge opens Employees at #approvals)
  if (opts && typeof opts.hash === 'string' && /^#[a-z0-9_-]{1,40}$/.test(opts.hash) && src.indexOf('#') < 0) src += opts.hash;
  panel.innerHTML = pbar(l) + goesWith(l) + (l.employee && OWN_DROP.indexOf(l.id) < 0 ? '<div id="droptile"></div>' : '') +
    '<iframe class="drillframe" id="drill-iframe" src="'+esc(src)+'" title="'+esc(l.title)+'" loading="lazy"></iframe>';
  panel.querySelectorAll('[data-goes]').forEach(b => b.addEventListener('click', () => { openLayer(b.getAttribute('data-goes')); const k = $('drill-back'); if (k) k.focus(); }));
  // "Explain this" copilot affordance (routes to Learn & Coach), then the per-layer
  // employee chat (both core-rendered into the overlay chrome).
  injectExplainThis(panel, l);
  if (window.Agents) Agents.injectLayerEmployee(panel, chipLayer(l));   // W3-10: TARS answers for a lead not hired
  // push any saved in-tile view edits once the drill-in loads
  const fr = $('drill-iframe');
  if (fr) fr.addEventListener('load', () => { if (window.Agents) Agents.pushViewConfig(l.id); });
  $('drill-back').onclick = closeDrill;
  showOverlay('ov');
}

function openSoon(l){
  const panel = $('panel');
  panel.innerHTML = pbar(l) +
    '<div class="drill-soon"><div class="ico" aria-hidden="true">'+esc(l.icon||'🧩')+'</div>'+
    '<h3>'+esc(l.title)+' — coming soon</h3>'+
    '<p>This layer is on the roadmap. When it ships it drops in here with its own drill-in and on-call employee — no rebuild.</p></div>';
  $('drill-back').onclick = closeDrill;
  showOverlay('ov');
}

// "+ Add a layer" → the Plans & Billing marketplace. A layer is turned on by the SERVER (an approved request, or a paid
// checkout the server confirms); the browser never turns one on. The board shows it once the server says it is active.
function openAddLayer(){
  const pb = layerById('plans-billing');
  const url = (pb && pb.drilldown) ? pb.drilldown + '#marketplace' : null;
  if (!url){ openSoon({ title:'Add a layer', icon:'➕' }); return; }
  const panel = $('panel');
  STATE.openLayer = 'plans-billing';
  panel.innerHTML =
    '<div class="pbar"><div class="pbar-l"><button class="back" type="button" id="drill-back">← Back</button><div class="ptitle" id="drill-title"><span aria-hidden="true">➕</span> Add a layer</div></div></div>'+
    '<iframe class="drillframe" id="drill-iframe" src="'+esc(url)+'" title="Add a layer" loading="lazy"></iframe>';
  if (window.Agents && pb) Agents.injectLayerEmployee(panel, chipLayer(pb));
  $('drill-back').onclick = closeDrill;
  showOverlay('ov');
}

// W6-09: both overlays are real dialogs (shared/fl-dialog.js): a role and a label, focus moved in and given back, Tab
// kept inside, the board behind them inert, Escape closing only the top one (onClose: what Escape did here before —
// the overlay goes and what the person may see is read again). Without fl-dialog.js they open and close as before.
function showOverlay(id){
  $(id).classList.add('on'); window.scrollTo(0,0); document.body.style.overflow='hidden'; if (id==='ov'){ mountDrillIdentity(); placeDrop(); }
  if (window.FLDialog) FLDialog.open($(id), { labelledBy: id==='ov' ? 'drill-title' : 'gov-title',
    initialFocus: id==='ov' ? '#drill-back' : '#ginput', onClose: () => { hideOverlay(id); recheckAccess(); } });
}
function hideOverlay(id){ $(id).classList.remove('on'); document.body.style.overflow=''; if (window.FLDialog) FLDialog.close($(id)); }
function closeDrill(){ hideOverlay('ov'); $('panel').innerHTML=''; placeDrop(); STATE.openLayer=null; recheckAccess(); loadEmployees(); }   // a tile (Quinn) may have hired or paused an employee

// Wrong-words dispatch, item E: the board's access fact — "Create your first company", the no-access card, the setup
// entry — was read once at start and outlived a grant or a revoke made elsewhere until the page was reloaded. It is
// re-read when the person comes back to the board: closing a screen, pressing REFRESH, returning to this tab. One read at
// a time; asks that arrive meanwhile are folded into one more read after it, so an older answer never lands last.
// A read that never answers must not hold the slot for the whole visit: past this limit the slot is freed and the next ask
// runs. The late answer, if it ever comes, lands only while no newer read has been asked (checkNewOperator). TD-266 DE-1.
const ACCESS_CHECK_MS = 15000;
let accessCheck = null, accessAgain = false;
// What the person may see, as one string: the access kind, the role, and the companies granted (a member's
// /api/me entity_codes). A company taken away leaves the kind at 'has' but changes this (W2-41 fix round 1, S-1).
function accessSignature(){
  const a = STATE.user && STATE.user.access;
  const codes = a && Array.isArray(a.entity_codes) ? a.entity_codes.map(String).sort().join(',') : '';
  return [STATE.accessKind, STATE.role, STATE.serverRole, codes].join('|');
}
function recheckAccess(){   // every caller is wired by startApp() or lives on the board, so the board has started
  if (accessCheck){ accessAgain = true; return; }
  const was = STATE.accessKind, sigWas = accessSignature();
  if (window.flAccess && flAccess.forget) flAccess.forget();   // (also forgets the /api/me answer, shared/fl-access.js)
  const role = Promise.resolve(loadRole()).catch(() => {});    // the server role is read again with the access fact
  Entitlement.load().catch(() => {});                           // W5-04: and the account's add-ons (paid tiles), from the server
  const check = Promise.all([role, Promise.resolve(checkNewOperator()).catch(() => {})]);
  accessCheck = Promise.race([check, new Promise(res => setTimeout(res, ACCESS_CHECK_MS))]).then(() => {
    accessCheck = null;
    // the figures follow: a grant or a revoke (of the kind, the role or one company) changes what Financial Health
    // and the home cards may say, so every answer is asked again; a refusal with nothing changed may have been lifted,
    // so the figures are asked again and the card answers stand for their TTL
    if (was !== undefined){
      if (accessSignature() !== sigWas){ fetchAll(); announce('What you can see has changed.'); }
      else if (STATE.status.fl === 'refused') fetchAll({ keepCards: true });
    }
    if (accessAgain){ accessAgain = false; recheckAccess(); }
  });
}

/* ── global controls ── */
function wireGlobalControls(){
  $('refresh-btn').onclick = forceRefresh;
  $('tars-btn').onclick = () => { if (window.Agents) Agents.openGlobal(); };
  // close overlays on backdrop click / Esc
  ['ov','gov'].forEach(id => $(id).addEventListener('click', e => { if (e.target.id===id){ hideOverlay(id); if(id==='ov'){ $('panel').innerHTML=''; placeDrop(); } recheckAccess(); } }));   // (through hideOverlay: the dialog lets go too)
  // (While the sign-in form is up, Esc presses its "Not now" if it has one and otherwise does nothing: it used to
  // close the tile underneath, unseen, and with it whatever was typed there)
  // W6-09: with fl-dialog.js loaded, Escape closes only the top dialog there (and marks the key handled); this listener
  // is the fallback for a press it did not handle: the setup modal on top closes alone, otherwise the overlays close.
  document.addEventListener('keydown', e => {
    if (e.key!=='Escape') return;
    if ($('login-gate')){ const nn = $('gate-notnow'); if (nn) nn.click(); return; }
    if (e.defaultPrevented || e.flDialogHandled) return;
    const sm = $('setup-modal');
    if (window.FLDialog && sm && FLDialog.top() === sm){ closeSetupModal(); return; }
    const was = $('ov').classList.contains('on') || $('gov').classList.contains('on');
    hideOverlay('ov'); hideOverlay('gov'); if (was) recheckAccess();
  });
  // the API token went away — in this window (fl-auth.js says so) or in a tile / another tab (storage event) —
  // or it now belongs to a different account than the one this page is presenting: then this page is someone
  // else's screen, and it is reloaded (boot presents whoever the token names).
  window.addEventListener('fl:auth-ended', syncSignIn);
  window.addEventListener('storage', e => {
    if (e && e.key !== null && e.key !== 'fl_auth_token' && e.key !== 'fl_auth_email' && e.key !== AUTH_KEY) return;
    if ($('login-gate')) return;                // the form has its own listener
    if (accountMoved()) { location.reload(); return; }
    syncSignIn();
  });
  // W5-08: a magic link taken in THIS tab after the board was already up (the link's sign-in check answered after
  // boot had started the app for the account already stored). A storage event never reaches the tab that wrote the
  // token, so without this the page would go on naming the old account while every call carried the new one. The
  // record follows the token; another account than the one on screen gets a fresh page. Same account: nothing.
  window.addEventListener('fl:auth-linked', () => {
    if ($('login-gate')) return;                // the form takes the link itself
    if (!(Auth.canTell() && flApi.authed())) return;
    followToken();
    if (accountMoved()) location.reload();
  });
  // back on this tab (or restored from the browser's back/forward cache): what was granted meanwhile shows
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible'){ recheckAccess(); loadApprovals(); } });
  // W3-08's inbox announces a decision (approve / turn down / confirm): the badge is read again, once
  window.addEventListener('tcc:approvals-changed', () => { loadApprovals(); });
  window.addEventListener('pageshow', e => { if (e && e.persisted) recheckAccess(); });
  // offline: the banner follows the browser's own online/offline answer
  window.addEventListener('online', renderOfflineBanner);
  window.addEventListener('offline', renderOfflineBanner);
  // Messages from the tiles. Every tile is a page of THIS site in an <iframe>, so its messages carry this page's origin;
  // a message from any other origin (a foreign frame, an opener, an embed) is ignored whole — tcc:ask-tars would
  // otherwise let any page type a question into TARS as the signed-in person, and tcc:open-layer drive the board.
  window.addEventListener('message', e => {
    if (!isOwnOrigin(e)) return;
    const d = e.data || {};
    // W5-04: a tile changed the account's plan (Plans & Billing after a checkout return, an add-on turned on) -> the
    // add-ons are read again from the server and the home re-drawn. 'tcc:purchase' (older Plans & Billing builds, and
    // the removal of an old browser grant) is the same message. Nothing in the message itself turns a tile on.
    if (d && (d.type === 'tcc:entitlements-changed' || d.type === 'tcc:purchase')){
      Entitlement.load().then(changed => { if (!changed) renderHome(); }, () => renderHome());
    }
    // the Entities tile just created a first company for a new operator -> drop the hero card
    if (d && d.type === 'tcc:newop-created'){
      if (STATE.newOperator){ STATE.newOperator = false; renderHome(); }
      fetchAll();
      recheckAccess();
    }
    // a tile's sign-in card asks for the sign-in form (same origin only — a tile of this site)
    if (d && d.type === 'tcc:signin:request') requestSignIn();
    // the Employees drill-in (W3-08) decided a draft: the badge and the roster are read again, and so is the account's
    // board_setup (W4-04a: an approved TARS area toggle changed it on the server; this window's copy would otherwise be
    // stale, and the next setup click here would write the old areas back over the approval). When the message carries
    // the approve answer's board_setup it is adopted at once, so a click before the re-read answers keeps it too.
    if (d && d.type === 'tcc:approvals-changed'){ loadApprovals(); loadEmployees(); adoptBoardSetup(d.board_setup); loadBoardSetup(); }
    // cross-tile nav: a drill-in iframe asks the shell to open another tile
    // (front-end cross-reference only — artifacts post {type:'tcc:open-layer', layer:'<id>'})
    if (d && d.type === 'tcc:open-layer' && typeof d.layer === 'string') openLayer(d.layer);
    // a tile hands a primed prompt to the global TARS chat (e.g. Strategy in Learn, Coach & Strategy)
    if (d && d.type === 'tcc:ask-tars' && typeof d.prompt === 'string' && window.Agents){
      Agents.openGlobal();
      const gi = $('ginput'), gs = $('gsend');
      if (gi && gs){ gi.value = d.prompt; gs.click(); }
    }
  });
}

// true when a message event came from this site's own origin (compared as parsed origins, never by prefix)
function isOwnOrigin(e){
  if (!e || typeof e.origin !== 'string' || !e.origin || e.origin === 'null') return false;
  try { return new URL(e.origin).origin === new URL(location.href).origin; } catch(err){ return false; }
}

function forceRefresh(){
  const btn = $('refresh-btn');
  btn.textContent = '↻ REFRESHING…'; btn.classList.add('refreshing');
  // re-pull live sources without nuking the SW cache (honest, fast)
  STATE.status.fl='pending'; refreshDataTiles();
  refreshAnnounce = !!(STATE.tenant.data_sources && STATE.tenant.data_sources.fl_api && window.flApi && flApi.call);   // W6-09: its answer is said once on #board-status
  fetchAll();
  recheckAccess();
  loadApprovals();
  if (STATE.role === 'member') loadTeamMe();
  if (fieldHomeOn()) loadFieldHome();
  setTimeout(()=>{ btn.textContent='↻ REFRESH'; btn.classList.remove('refreshing'); }, 900);
}

/* go */
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

/* expose a few internals for the agents module */
window.TCC = { STATE, layerById, visibleLayers, fmtMoney, fmtTs, esc,
  cardFigure, cardFigures: CARD_FIGURES, systemRollup, systemVerdict, portfolioFigures,
  chipLayer, srcState, loadMarket, loadApprovals, shellData, paintShell, bindTiles: bindTileClicks };

/* Phase 3 dual-mode setup API — the TARS chips (agents.js) call THESE to execute setup AS THE
   SIGNED-IN USER (create entities, turn areas on, hire/skip employees, file to Document Navigator).
   This is the write-capable, user-driven path; the read-only advisor stays read-only. Both modes
   (manual board clicks + TARS chips) share this same engine, so they're fully interchangeable. */
window.FLSetup = {
  areas: function(){ return (STATE.registry.groups||[]).filter(function(g){ return layersInGroup(g.id).length; })
    .map(function(g){ return { id:g.id, label:g.label, employee:areaEmployee(g.id), active:areaActive(g.id), hire:areaHire(g.id) }; }); },
  areaEmployee: areaEmployee, areaActive: areaActive, areaHire: areaHire,
  // activateArea / hireArea / completeSetup / restartSetup resolve to { ok, msg, offline?, local? } — the screen says msg
  activateArea: activateArea, hireArea: hireArea,
  openAreaSetup: openAreaSetup, openEmployeesManager: openEmployeesManager,
  restartSetup: restartSetup, completeSetup: completeSetup,
  offlineRefusal: offlineRefusal,
  fileToDocNav: fileToDocNav,
  createEntity: function(payload){ return (window.flEntities && flEntities.create) ? flEntities.create(payload) : Promise.resolve(null); },
  createRecord: function(payload){ return (window.flRecords && flRecords.create) ? flRecords.create(payload) : Promise.resolve(null); },
  refresh: refreshBoard
};
