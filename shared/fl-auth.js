/* ════════════════════════════════════════════════════════════════
   fl-auth.js — real Supabase Auth for the static TCC (Lane 1 unlock).

   Email + password sign-in against the project's Supabase Auth REST endpoint,
   using the PUBLIC publishable (anon) key — safe to ship client-side: it only
   permits auth + RLS-gated requests, never privileged data access. On success
   the access_token (ES256 JWT) is stored in `fl_auth_token`, which fl-api.js
   reads to authenticate /api/* calls. Config comes from window.FL_SUPABASE
   ({url, anon}); if absent, configured() is false and callers fall back to the
   local demo session (no lockout).

   Password is the reliable single-operator path today. Magic-link sign-in (W5-08) is built and
   OFF: requestMagicLink / consumeLinkSession / mountMagicLink do nothing unless
   window.FL_MAGIC_LINK_ENABLED === true, which is set NOWHERE in this repo (the FL_BILLING_LIVE
   pattern). The flag is the board's half only: GoTrue's /auth/v1/otp answers anyone holding the
   public key, so the real server-side off is Supabase Auth's own email / magic-link settings
   (the owner's dashboard step). A link never creates an account (create_user:false).
   ════════════════════════════════════════════════════════════════ */
(function () {
  if (window.flAuth) return;
  // Fall back to the public project config when FL_SUPABASE isn't set — e.g. inside a drill-in
  // artifact iframe, which doesn't inherit the top-level <script> config. The anon/publishable key
  // is public by design (TD-105 — same key already shipped in index.html); RLS + JWKS enforce
  // security. This is what lets token refresh work from inside a tile, not just the shell.
  var CFG = window.FL_SUPABASE || {
    url: 'https://vnsbmzbnvszgsibttkot.supabase.co',
    anon: 'sb_publishable_lAyX64SeqyQz8dyA25i91w_1jp7dxaL',
  };
  // config/env.js's '?env=<copy>' (developer address, off production) for emailed-link redirects, else ''.
  // Read at call time; no env.js (the main board and tiles today) means '' and the redirect is unchanged.
  function envSuffix() {
    try {
      var s = window.FL_ENV && window.FL_ENV.redirectSuffix;
      return (typeof s === 'string' && /^\?env=[a-z]+$/.test(s)) ? s : '';
    } catch (e) { return ''; }
  }
  var _expired = false;   // true once a refresh CONFIRMS the session is dead (vs merely signed-out)

  // The same fact, where every window can read it. `_expired` alone lives in ONE window for ONE page load, and
  // the board and each tile (an <iframe>) run their own copy of this file — so a session that ended in one of
  // them had "never signed in" as far as the others could tell, and as far as anyone could tell after a reload.
  // ENDED_KEY is written beside the cleared token and removed by the next sign-in or a deliberate sign-out.
  var ENDED_KEY = 'fl_auth_ended';
  function markEnded(emailAddr) {
    _expired = true;
    try { localStorage.setItem(ENDED_KEY, JSON.stringify({ at: Date.now(), email: emailAddr || '' })); } catch (e) {}
    // a "storage" event never reaches the window that wrote, so say it here too (the board listens)
    try { window.dispatchEvent(new CustomEvent('fl:auth-ended')); } catch (e) {}
  }
  function clearEnded() {
    _expired = false;
    try { localStorage.removeItem(ENDED_KEY); } catch (e) {}
  }
  // { at, email } when a session ended and nobody has signed in since; null otherwise. A live token wins.
  function ended() {
    try {
      if (localStorage.getItem('fl_auth_token')) return null;
      var v = JSON.parse(localStorage.getItem(ENDED_KEY) || 'null');
      if (!v || typeof v !== 'object') return null;
      return { at: Number(v.at) || 0, email: typeof v.email === 'string' ? v.email : '' };
    } catch (e) { return null; }
  }

  function configured() { return !!(CFG.url && CFG.anon); }

  // Write a GoTrue session answer to storage: the ONE place a sign-in stores tokens (the password grant with no
  // second factor, the two-step verify, and the enrolment verify all come through here).
  function _storeSession(data, fallbackEmail) {
    try {
      localStorage.setItem('fl_auth_token', data.access_token || '');
      if (data.refresh_token) localStorage.setItem('fl_auth_refresh', data.refresh_token);
      localStorage.setItem('fl_auth_exp', String(Date.now() + ((data.expires_in || 3600) * 1000)));
      localStorage.setItem('fl_auth_email', (data.user && data.user.email) || fallbackEmail || '');
    } catch (e) {}
    clearEnded();       // fresh session
  }

  // ── small GoTrue helpers (W3-11). Every call here goes to the sign-in service only, never to the FL API, so the
  // FL API never sees a password, a two-step secret or a code. ──
  function _esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function _headers(bearer) {
    var h = { 'apikey': CFG.anon, 'Content-Type': 'application/json' };
    if (bearer) h.Authorization = 'Bearer ' + bearer;
    return h;
  }
  // { ok, status, data }. Throws only when the network itself fails (callers turn that into 'network').
  async function _gotrue(method, path, bearer, body) {
    var opt = { method: method, headers: _headers(bearer) };
    if (body !== undefined) opt.body = JSON.stringify(body);
    var res = await fetch(CFG.url + path, opt);
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }    // a 204 answer carries no body
    return { ok: !!res.ok, status: res.status, data: (data && typeof data === 'object') ? data : {} };
  }
  function _errText(r) {
    var d = r.data || {};
    return String(d.msg || d.error_description || d.message || d.error || ('HTTP ' + r.status));
  }
  function _errCode(r) {
    var d = r.data || {};
    return String(d.error_code || d.code || d.error || '');
  }
  function _isReauth(r) {
    return /reauthentication_needed|insufficient_aal/i.test(_errCode(r)) ||
      /reauthenticat|insufficient_aal|\baal2\b/i.test(_errText(r));
  }
  // A token fresh enough to use: refreshed first when it is inside its last minute (through the one shared refresh).
  async function _liveToken() {
    if (needsRefresh()) { try { await refresh(); } catch (e) {} }
    return token();
  }
  function _verifiedTotp(user) {
    var f = (user && Array.isArray(user.factors)) ? user.factors : [];
    return f.filter(function (x) { return x && x.factor_type === 'totp' && x.status === 'verified'; });
  }
  // Best effort: end a half-finished (password-only) session on the server, so a cancelled two-step sign-in leaves
  // nothing usable behind. Not awaited; a failure changes nothing here.
  function _revokeLocal(bearer) {
    try {
      var p = fetch(CFG.url + '/auth/v1/logout?scope=local', { method: 'POST', headers: _headers(bearer) });
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {}
  }

  var WRONG_CODE = 'That code did not work. Check the time on your phone and try again.';
  var CODE_NEEDED = 'Two-step code needed to finish signing in.';
  var TOO_FAST = 'Too many tries. Wait a minute, then try again.';
  var SIGN_IN_TOO_LONG = 'The sign-in took too long. Sign in again.';
  var MAX_CODE_TRIES = 10;

  // The two-step part of a sign-in. `first` is the password grant's answer (an aal1 session that is NOT stored).
  // Each try takes a fresh challenge (a challenge is short-lived, and a wrong code may have spent it), asks the
  // person for the code, and verifies it. Only the verify answer, an aal2 session, is ever stored.
  async function _totpStep(first, emailAddr, factor, askCode) {
    var aal1 = first.access_token || '';
    var path = '/auth/v1/factors/' + encodeURIComponent(String(factor.id || ''));
    var problem = '';
    for (var attempt = 0; attempt < MAX_CODE_TRIES; attempt++) {
      var ch;
      try { ch = await _gotrue('POST', path + '/challenge', aal1, {}); }
      catch (e) { _revokeLocal(aal1); return { error: 'Could not reach Supabase. Check your connection.' }; }
      if (!ch.ok || !ch.data.id) {
        _revokeLocal(aal1);
        return { error: 'Could not start the two-step check (' + ch.status + '). Try signing in again.' };
      }
      var code = null;
      try {
        code = await askCode({ factor_id: factor.id, friendly_name: factor.friendly_name || '', attempt: attempt,
                               error: problem, email: emailAddr });
      } catch (e) { code = null; }
      code = (code == null) ? '' : String(code).replace(/\s+/g, '');
      if (!code) { _revokeLocal(aal1); return { error: CODE_NEEDED }; }
      var v;
      try { v = await _gotrue('POST', path + '/verify', aal1, { challenge_id: ch.data.id, code: code }); }
      catch (e) { problem = 'Could not reach the sign-in service. Check your connection and try again.'; continue; }
      if (v.ok && v.data.access_token) {
        _storeSession(v.data, emailAddr);
        return { user: v.data.user || first.user, access_token: v.data.access_token };
      }
      // Only 400/422 mean the code itself was refused. 429 is the service's rate limit (the code may have been
      // right), and 401 means the half session has run out: it is ended, and the person signs in again.
      if (v.status === 401) { _revokeLocal(aal1); return { error: SIGN_IN_TOO_LONG }; }
      problem = (v.status === 400 || v.status === 422) ? WRONG_CODE
        : v.status === 429 ? TOO_FAST
        : 'The sign-in service did not answer (' + v.status + '). Try again.';
    }
    _revokeLocal(aal1);
    return { error: 'Too many tries. Sign in again to get a fresh start.' };
  }

  async function signIn(email, password, opts) {
    if (!configured()) return { error: 'Auth is not configured.' };
    try {
      var res = await fetch(CFG.url + '/auth/v1/token?grant_type=password', {
        method: 'POST',
        headers: { 'apikey': CFG.anon, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email, password: password }),
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) {
        return { error: data.error_description || data.msg || data.error || ('Sign-in failed (' + res.status + ')') };
      }
      // W3-11: an account with a VERIFIED authenticator factor gets a second step. The password grant's token is
      // only aal1: it is held here, never written to storage, and replaced by the verify answer (aal2).
      // Unverified factors (an enrolment never finished) are ignored, as GoTrue itself ignores them.
      var totp = _verifiedTotp(data.user);
      if (totp.length) {
        var ask = (opts && typeof opts.askCode === 'function') ? opts.askCode : _askCodeModal;
        return await _totpStep(data, email, totp[0], ask);
      }
      _storeSession(data, email);
      return { user: data.user, access_token: data.access_token };
    } catch (e) {
      return { error: 'Could not reach Supabase. Check your connection.' };
    }
  }

  // Self-service password reset: ask GoTrue to email a recovery link that lands on the dedicated
  // /reset-password/ handler. GoTrue returns 200 whether or not the address has an account (no
  // account enumeration), so callers must keep the confirmation message neutral. redirect_to is the
  // allow-listed reset page; 429 (rate-limited) is surfaced distinctly so the UI can say "wait".
  async function requestPasswordReset(emailAddr) {
    if (!configured()) return { error: 'not_configured' };
    var redirectTo = location.origin + '/reset-password/' + envSuffix();
    try {
      var res = await fetch(CFG.url + '/auth/v1/recover?redirect_to=' + encodeURIComponent(redirectTo), {
        method: 'POST',
        headers: { 'apikey': CFG.anon, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: emailAddr }),
      });
      if (res.ok) return { ok: true };
      if (res.status === 429) return { error: 'rate_limited' };
      var data = await res.json().catch(function () { return {}; });
      return { error: data.error_description || data.msg || data.error || ('HTTP ' + res.status) };
    } catch (e) {
      return { error: 'network' };
    }
  }

  // ── magic-link sign-in (W5-08), OFF unless window.FL_MAGIC_LINK_ENABLED === true (set nowhere) ──
  function magicLinkEnabled() {
    try { return window.FL_MAGIC_LINK_ENABLED === true; } catch (e) { return false; }
  }

  // Ask GoTrue to email a one-time sign-in link for an EXISTING account (create_user:false: it never makes one).
  // With create_user:false GoTrue answers 200 for an address with an account and a 4xx (422 'Signups not allowed
  // for otp', or 400) for one without. Both become {ok:true}, so the screen shows the same neutral 'if an account
  // exists' message either way (no enumeration). Only 429, a 5xx or a network failure read differently. redirect_to
  // is the board itself, the allow-listed origin. Flag off: no request at all.
  async function requestMagicLink(emailAddr) {
    if (!magicLinkEnabled()) return { error: 'not_enabled' };
    if (!configured()) return { error: 'not_configured' };
    var addr = String(emailAddr == null ? '' : emailAddr).trim();
    if (!addr) return { error: 'email_needed' };
    var redirectTo = location.origin + '/' + envSuffix();
    try {
      var res = await fetch(CFG.url + '/auth/v1/otp?redirect_to=' + encodeURIComponent(redirectTo), {
        method: 'POST',
        headers: { 'apikey': CFG.anon, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: addr, create_user: false }),
      });
      if (res.ok) return { ok: true };
      if (res.status === 429) return { error: 'rate_limited' };
      // an unknown address (400/422) reads exactly like a known one: the neutral 'if an account exists' answer
      if (res.status === 400 || res.status === 422) return { ok: true };
      return { error: 'failed' };
    } catch (e) {
      return { error: 'network' };
    }
  }

  // The tokens a magic link brought back in the address (#access_token=...&type=magiclink), or null. Any other
  // type (recovery stays with /reset-password/) and any hash without an access token is not ours.
  function _linkFragment() {
    try {
      var h = String((location && location.hash) || '');
      if (h.charAt(0) === '#') h = h.slice(1);
      if (!h) return null;
      var q = new URLSearchParams(h);
      // An expired or already-used link comes back as GoTrue's error fragment (#error=access_denied&error_code=
      // otp_expired&error_description=...) with no token. Taken only while the flag is on, only on the board's own
      // page (the link's redirect_to is the origin's '/') and only with both GoTrue keys, so no other page's hash is
      // touched; its description is never read or shown.
      if (!q.get('access_token') && q.get('error') && q.get('error_code') && magicLinkEnabled() && _onBoardRoot())
        return { error: 'link_expired' };
      if (q.get('type') !== 'magiclink' || !q.get('access_token')) return null;
      return { access_token: q.get('access_token'), refresh_token: q.get('refresh_token') || '',
               expires_in: parseInt(q.get('expires_in') || '3600', 10) || 3600 };
    } catch (e) { return null; }
  }
  function _onBoardRoot() {
    try { var p = String((location && location.pathname) || ''); return p === '/' || p === '/index.html'; }
    catch (e) { return false; }
  }
  function _stripHash() {
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
  }

  // Run once at load. A magic-link answer becomes the session the same way a password sign-in does: an account
  // with a verified authenticator factor first passes the same two-step check (nothing is stored before the code
  // is verified), otherwise the tokens are stored through _storeSession. The tokens leave the address bar at once,
  // and are not taken at all while the flag is off. Answers {consumed:false} when there was nothing to take.
  async function consumeLinkSession(opts) {
    var frag = _linkFragment();
    if (!frag) return { consumed: false };
    _stripHash();
    if (frag.error) return { consumed: false, error: frag.error };
    if (!magicLinkEnabled()) return { consumed: false, error: 'not_enabled' };
    if (!configured()) return { consumed: false, error: 'not_configured' };
    var who;
    try { who = await _gotrue('GET', '/auth/v1/user', frag.access_token); }
    catch (e) { return { consumed: false, error: 'network' }; }
    if (!who.ok || !who.data.id) return { consumed: false, error: 'link_expired' };
    var user = who.data;
    var addr = String(user.email || '');
    var first = { access_token: frag.access_token, refresh_token: frag.refresh_token,
                  expires_in: frag.expires_in, user: user };
    var totp = _verifiedTotp(user);
    var out;
    if (totp.length) {
      var ask = (opts && typeof opts.askCode === 'function') ? opts.askCode : _askCodeModal;
      out = await _totpStep(first, addr, totp[0], ask);
    } else {
      _storeSession(first, addr);
      out = { user: user, access_token: first.access_token };
    }
    if (out && out.error) return { consumed: false, error: out.error };
    try { window.dispatchEvent(new CustomEvent('fl:auth-linked')); } catch (e) {}
    return { consumed: true };
  }

  // On the board's sign-in card: an "Email me a sign-in link" button right after "Forgot password?", using the same
  // email field and message line. Nothing is added while the flag is off. Answers whether a button was added.
  function mountMagicLink(gateEl) {
    try {
      if (!magicLinkEnabled() || !gateEl || !gateEl.querySelector) return false;
      var forgot = gateEl.querySelector('#gate-forgot');
      if (!forgot || !forgot.parentNode || gateEl.querySelector('#gate-magic')) return false;
      var btn = document.createElement('button');
      btn.className = 'gate-link';
      btn.type = 'button';
      btn.id = 'gate-magic';
      btn.style.marginTop = '4px';
      btn.textContent = 'Email me a sign-in link';
      forgot.parentNode.insertBefore(btn, forgot.nextSibling);
      btn.addEventListener('click', async function () {
        var emailEl = gateEl.querySelector('#gate-email');
        var err = gateEl.querySelector('#gate-err');
        var addr = String((emailEl && emailEl.value) || '').trim();
        if (!err) return;
        err.style.display = 'block';
        if (!addr) {
          err.style.color = 'var(--mut)';
          err.textContent = 'Enter your email above first — we’ll send a sign-in link there.';
          try { emailEl.focus(); } catch (e) {}
          return;
        }
        btn.disabled = true; var label = btn.textContent; btn.textContent = 'Sending…';
        var res = await requestMagicLink(addr);
        btn.disabled = false; btn.textContent = label;
        if (res && res.ok) {
          err.style.color = 'var(--mut)';
          err.textContent = 'If an account exists for ' + addr + ', a sign-in link is on its way. Check your email ' +
            '(and spam). The link works once. If it doesn’t arrive in a few minutes, contact your administrator.';
        } else if (res && res.error === 'rate_limited') {
          err.style.color = 'var(--red)';
          err.textContent = 'Too many requests — wait a minute and try again.';
        } else {
          err.style.color = 'var(--red)';
          err.textContent = 'Couldn’t send a sign-in link just now. Try again in a moment.';
        }
      });
      return true;
    } catch (e) { return false; }
  }

  // A deliberate sign-out is not an ended session: it leaves no "ended" note behind.
  function signOut() {
    try {
      ['fl_auth_token', 'fl_auth_refresh', 'fl_auth_exp', 'fl_auth_email']
        .forEach(function (k) { localStorage.removeItem(k); });
    } catch (e) {}
    clearEnded();
  }

  function token() { try { return localStorage.getItem('fl_auth_token'); } catch (e) { return null; } }
  function email() { try { return localStorage.getItem('fl_auth_email'); } catch (e) { return null; } }

  // Access tokens expire after ~1h. needsRefresh() is true when the stored token is within 60s of
  // its expiry (fl_auth_exp), so callers can refresh proactively before a request 401s.
  function needsRefresh() {
    try {
      if (!localStorage.getItem('fl_auth_token')) return false;
      var exp = parseInt(localStorage.getItem('fl_auth_exp') || '0', 10);
      return exp ? (Date.now() > exp - 60000) : false;
    } catch (e) { return false; }
  }

  // expired() = a refresh CONFIRMED the session is dead (refresh token rejected). Distinct from a
  // plain signed-out state — lets the UI say "your session expired" instead of a misleading empty.
  // Read from storage as well as from this window, so the board, every tile and the next page load agree.
  function expired() { return !token() && (_expired || !!ended()); }

  // Exchange the stored refresh token for a new access token. Returns true on success.
  // On an AUTH rejection (refresh token bad/expired) it clears the session and marks it ended.
  // On anything that is NOT the sign-in service saying "this session is over" — a network error, a rate
  // limit, a server error, an unreadable answer — it returns false WITHOUT clearing: the session may be alive.
  //
  // ONE request at a time (TD-267). The board's REFRESH re-reads the figures and the access at once, and each
  // read asks for a refresh when the token is past its hour — so one click sent the same refresh token twice.
  // The first ask starts the request; every ask that arrives while it is out is handed the same promise; the
  // slot is emptied when it settles, so the next ask after that starts a fresh one. The slot is per window
  // (this file runs once in the board and once in each tile), so a tile still refreshes for itself.
  var _refreshing = null;
  function refresh() {
    if (!_refreshing) {
      _refreshing = _refreshOnce().then(
        function (ok) { _refreshing = null; return ok; },
        function () { _refreshing = null; return false; }   // _refreshOnce answers false itself; belt and braces
      );
    }
    return _refreshing;
  }
  // A request that never settles would hold the shared slot for the life of the page, and every later ask would
  // join it instead of sending its own. After REFRESH_TIMEOUT_MS it is abandoned: that is no verdict (nothing is
  // cleared, nothing marked ended), the slot empties, and the next ask sends a fresh request.
  var REFRESH_TIMEOUT_MS = 15000;
  async function _refreshOnce() {
    if (!configured()) return false;
    var rt = null; try { rt = localStorage.getItem('fl_auth_refresh'); } catch (e) {}
    var who = email();
    if (!rt) { signOut(); markEnded(who); return false; }
    var ctl = null, timer = null;
    try { if (typeof AbortController !== 'undefined') ctl = new AbortController(); } catch (e) {}
    try {
      if (ctl) timer = setTimeout(function () { try { ctl.abort(); } catch (e) {} }, REFRESH_TIMEOUT_MS);
      var res = await fetch(CFG.url + '/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        headers: { 'apikey': CFG.anon, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: rt }),
        signal: ctl ? ctl.signal : undefined,
      });
      var data = await res.json().catch(function () { return {}; });
      // The answer is about the session this request was SENT for. If storage holds a different one by now —
      // another window refreshed it, or the person signed out, or someone signed in — the answer says nothing
      // about what is here: it must not end it, and must not write an old session back over it.
      var cur = null; try { cur = localStorage.getItem('fl_auth_refresh'); } catch (e) {}
      if (cur !== rt) return !!token();
      if (res.status === 400 || res.status === 401 || res.status === 403) { signOut(); markEnded(who); return false; }
      if (!res.ok || !data.access_token) return false;   // 429 / 5xx / no token in the answer — not a verdict
      try {
        localStorage.setItem('fl_auth_token', data.access_token);
        if (data.refresh_token) localStorage.setItem('fl_auth_refresh', data.refresh_token);
        localStorage.setItem('fl_auth_exp', String(Date.now() + ((data.expires_in || 3600) * 1000)));
      } catch (e) {}
      clearEnded();
      return true;
    } catch (e) {
      return false;   // network error or timeout — don't clear; could be transient
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // ── self-service for the signed-in person (W3-11): change password, sign out everywhere, two-step sign-in.
  // Every one talks to the sign-in service for the person's OWN account, never throws, and answers
  // {error:'not_configured'} without config and {error:'network'} when the service cannot be reached. ──

  // Same rule as reset-password/index.html: at least 8 characters, refused here with no request.
  async function changePassword(newPw) {
    try {
      if (!configured()) return { error: 'not_configured' };
      if (typeof newPw !== 'string' || newPw.length < 8) return { error: 'too_short' };
      var tok = await _liveToken();
      if (!tok) return { error: 'session_expired' };
      var r;
      try { r = await _gotrue('PUT', '/auth/v1/user', tok, { password: newPw }); }
      catch (e) { return { error: 'network' }; }
      if (r.ok) return { ok: true };
      if (r.status === 401) return { error: 'session_expired' };
      if (_isReauth(r)) return { error: 'reauth_needed' };
      return { error: _esc(_errText(r)) };     // the server's own words, escaped for whoever shows them
    } catch (e) { return { error: 'network' }; }
  }

  // Revoke every session of this account on the server, then ALWAYS end this browser's session, even when the
  // server could not be reached. `revoked` says whether the server confirmed it. An access token already held by
  // another device keeps working until it runs out (up to an hour); the page that calls this says so.
  // The token goes through the one shared refresh first (a page left open past the hour holds an expired one), and a
  // token the server still refuses is refreshed and tried once more. When nothing was revoked, `reason` says why:
  // 'session_expired' (this browser's sign-in had already run out) or 'network' (the service could not be reached).
  async function signOutAll() {
    if (!configured()) return { error: 'not_configured' };
    var revoked = false, reason = 'session_expired';
    var LOGOUT = '/auth/v1/logout?scope=global';
    try {
      var tok = await _liveToken();
      if (tok) {
        var r = await _gotrue('POST', LOGOUT, tok);
        var noVerdict = false;
        if (r.status === 401) {
          var again = false;
          try { again = await refresh(); } catch (e) { again = false; }
          var tok2 = token();
          if (again && tok2 && tok2 !== tok) r = await _gotrue('POST', LOGOUT, tok2);
          // The refresh failed but left the session in place (network, 429, 5xx): the sign-in service gave no
          // verdict, so the session may well be alive. That is "could not be reached", not "already run out".
          // Only a refresh that cleared the session (refresh token refused) proves it had run out.
          else if (!again && tok2) noVerdict = true;
        }
        revoked = !!r.ok;
        if (!revoked) {
          reason = noVerdict ? 'network' : (r.status === 401 || r.status === 403) ? 'session_expired' : 'network';
        }
      }
    } catch (e) { revoked = false; reason = 'network'; }
    signOut();
    return revoked ? { ok: true, revoked: true } : { ok: true, revoked: false, reason: reason };
  }

  async function _authed(method, path, body) {
    if (!configured()) return { fail: { error: 'not_configured' } };
    var tok = await _liveToken();
    if (!tok) return { fail: { error: 'session_expired' } };
    try { return { r: await _gotrue(method, path, tok, body), tok: tok }; }
    catch (e) { return { fail: { error: 'network' } }; }
  }

  // [{id, friendly_name, status}] for the account's authenticator (TOTP) factors, verified or not.
  async function listFactors() {
    try {
      var a = await _authed('GET', '/auth/v1/user');
      if (a.fail) return a.fail;
      if (a.r.status === 401) return { error: 'session_expired' };
      if (!a.r.ok) return { error: _esc(_errText(a.r)) };
      var f = Array.isArray(a.r.data.factors) ? a.r.data.factors : [];
      return f.filter(function (x) { return x && x.factor_type === 'totp'; })
        .map(function (x) {
          return { id: String(x.id || ''), friendly_name: String(x.friendly_name || ''), status: String(x.status || '') };
        });
    } catch (e) { return { error: 'network' }; }
  }

  // Start an authenticator enrolment. The secret comes back to the caller to show once; it is never stored or
  // logged here.
  async function enroll(friendlyName) {
    try {
      var body = { factor_type: 'totp' };
      if (friendlyName) body.friendly_name = String(friendlyName);
      var a = await _authed('POST', '/auth/v1/factors', body);
      if (a.fail) return a.fail;
      var r = a.r;
      if (r.ok) {
        var t = r.data.totp || {};
        return { id: String(r.data.id || ''), qr_code: String(t.qr_code || ''), secret: String(t.secret || ''),
                 uri: String(t.uri || '') };
      }
      if (r.status === 401) return { error: 'session_expired' };
      if (/not_enabled|disabled/i.test(_errCode(r)) || /disabled|not enabled/i.test(_errText(r))) {
        return { error: 'not_enabled' };
      }
      if (_isReauth(r)) return { error: 'reauth_needed' };
      return { error: _esc(_errText(r)) };
    } catch (e) { return { error: 'network' }; }
  }

  // Finish an enrolment: challenge, then verify the person's first code. Success means the factor is verified and
  // this browser now holds an aal2 session, stored exactly as a two-step sign-in stores it.
  async function verifyEnroll(factorId, code) {
    try {
      code = (code == null) ? '' : String(code).replace(/\s+/g, '');
      if (!code) return { error: 'code_needed' };
      var path = '/auth/v1/factors/' + encodeURIComponent(String(factorId || ''));
      var a = await _authed('POST', path + '/challenge', {});
      if (a.fail) return a.fail;
      if (a.r.status === 401) return { error: 'session_expired' };
      if (!a.r.ok || !a.r.data.id) return { error: _esc(_errText(a.r)) };
      var v;
      try { v = await _gotrue('POST', path + '/verify', a.tok, { challenge_id: a.r.data.id, code: code }); }
      catch (e) { return { error: 'network' }; }
      if (v.ok && v.data.access_token) {
        _storeSession(v.data, email());
        return { ok: true };
      }
      if (v.status === 401) return { error: 'session_expired' };
      if (v.status === 429) return { error: 'rate_limited' };
      if (v.status === 400 || v.status === 422) return { error: 'wrong_code' };
      return { error: _esc(_errText(v)) };
    } catch (e) { return { error: 'network' }; }
  }

  async function unenroll(factorId) {
    try {
      var a = await _authed('DELETE', '/auth/v1/factors/' + encodeURIComponent(String(factorId || '')));
      if (a.fail) return a.fail;
      if (a.r.ok) return { ok: true };
      if (a.r.status === 401) return { error: 'session_expired' };
      if (_isReauth(a.r)) return { error: 'reauth_needed' };
      return { error: _esc(_errText(a.r)) };
    } catch (e) { return { error: 'network' }; }
  }

  // 'aal2' | 'aal1' | null, read from the stored token's payload. FOR DISPLAY ONLY: nothing is verified here and it
  // never decides access (the server reads the verified token).
  function aal() {
    try {
      var t = token();
      if (!t) return null;
      var part = String(t).split('.')[1];
      if (!part) return null;
      var b64 = part.replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      var claims = JSON.parse(atob(b64));
      var v = claims && claims.aal;
      return v === 'aal2' ? 'aal2' : v === 'aal1' ? 'aal1' : null;
    } catch (e) { return null; }
  }

  // Open the Account page (change password, sign out everywhere, two-step sign-in) in the top window.
  function openSecurity() {
    var url = _ROOT + 'account/';
    try { window.top.location.href = url; return; } catch (e) {}
    try { location.href = url; } catch (e) {}
  }

  window.flAuth = {
    configured: configured, signIn: signIn, signOut: signOut, token: token, email: email,
    requestPasswordReset: requestPasswordReset,
    refresh: refresh, needsRefresh: needsRefresh, expired: expired,
    ended: ended, markEnded: markEnded,
    mountReportButton: function () { _mountReportButton(); },   // callable after in-window login
    changePassword: changePassword, signOutAll: signOutAll, aal: aal, openSecurity: openSecurity,
    mfa: { listFactors: listFactors, enroll: enroll, verifyEnroll: verifyEnroll, unenroll: unenroll },
    // W5-08: magic-link sign-in, OFF unless window.FL_MAGIC_LINK_ENABLED === true (set nowhere)
    magicLinkEnabled: magicLinkEnabled, requestMagicLink: requestMagicLink,
    consumeLinkSession: consumeLinkSession, mountMagicLink: mountMagicLink,
    linkSession: null,     // the load-time consumeLinkSession() promise (set below)
  };
  // Once, at load: take a magic-link answer out of the address (a no-op without one).
  try { window.flAuth.linkSession = consumeLinkSession(); } catch (e) {}

  // ── the default two-step code prompt (W3-11) ──
  // signIn asks for the authenticator code through opts.askCode when a caller gives one. Every existing caller (the
  // board's sign-in, the create-account sign-in, the Sensitive Documents re-check) passes none and gets this
  // self-styled modal, built the same way as the report-an-issue modal. It works in the top window and inside a
  // tile's frame. Resolves the typed code, or null when the person cancels. Mounted once and reused.
  var _askPending = null;
  function _askCodeModal(state) {
    return new Promise(function (resolve) {
      try {
        if (typeof document === 'undefined' || !document.body) { resolve(null); return; }
        if (_askPending) { var prev = _askPending; _askPending = null; prev(null); }
        var modal = document.getElementById('fl-mfa-modal');
        if (!modal) {
          var style = document.createElement('style');
          style.id = 'fl-mfa-style';
          style.textContent =
            '#fl-mfa-modal{position:fixed;inset:0;z-index:2147483002;display:none;align-items:center;' +
              'justify-content:center;background:rgba(0,0,0,.55)}' +
            '#fl-mfa-modal.open{display:flex}' +
            '#fl-mfa-card{background:#0f172a;color:#e5e7eb;border:1px solid rgba(148,163,184,.35);border-radius:14px;' +
              'padding:18px;width:min(360px,92vw);box-shadow:0 12px 40px rgba(0,0,0,.5);' +
              'font:14px system-ui,-apple-system,sans-serif}' +
            '#fl-mfa-card h3{margin:0 0 6px;font-size:15px}' +
            '#fl-mfa-card p{margin:0 0 10px;color:#9ca3af;font-size:13px}' +
            '#fl-mfa-code{width:100%;box-sizing:border-box;background:#111827;color:#e5e7eb;letter-spacing:.3em;' +
              'border:1px solid rgba(148,163,184,.35);border-radius:8px;padding:10px;font:600 18px system-ui;' +
              'text-align:center}' +
            '#fl-mfa-msg{margin-top:8px;font-size:12.5px;min-height:16px;color:#f87171}' +
            '#fl-mfa-row{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}' +
            '#fl-mfa-row button{border-radius:8px;padding:8px 14px;font:600 13px system-ui;cursor:pointer;' +
              'border:1px solid transparent}' +
            '#fl-mfa-cancel{background:transparent;color:#9ca3af;border-color:rgba(148,163,184,.35)}' +
            '#fl-mfa-verify{background:#2563eb;color:#fff}';
          (document.head || document.body).appendChild(style);
          modal = document.createElement('div');
          modal.id = 'fl-mfa-modal';
          modal.setAttribute('role', 'dialog');
          modal.setAttribute('aria-modal', 'true');
          modal.setAttribute('aria-labelledby', 'fl-mfa-title');
          modal.innerHTML =
            '<div id="fl-mfa-card">' +
              '<h3 id="fl-mfa-title">Enter your authenticator code</h3>' +
              '<p>Open the authenticator app on your phone and type the 6-digit code it shows for this account.</p>' +
              '<input id="fl-mfa-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" ' +
                'aria-label="6-digit code">' +
              '<div id="fl-mfa-msg" role="status"></div>' +
              '<div id="fl-mfa-row">' +
                '<button id="fl-mfa-cancel" type="button">Cancel</button>' +
                '<button id="fl-mfa-verify" type="button">Verify</button>' +
              '</div>' +
            '</div>';
          document.body.appendChild(modal);
          var input = modal.querySelector('#fl-mfa-code');
          var finish = function (val) {
            modal.classList.remove('open');
            var r = _askPending; _askPending = null;
            if (r) r(val);
          };
          var submit = function () {
            var v = String(input.value || '').replace(/\s+/g, '');
            if (!/^\d{6}$/.test(v)) {
              modal.querySelector('#fl-mfa-msg').textContent = 'Type the 6 digits from your authenticator app.';
              return;
            }
            finish(v);
          };
          modal.querySelector('#fl-mfa-verify').addEventListener('click', submit);
          modal.querySelector('#fl-mfa-cancel').addEventListener('click', function () { finish(null); });
          input.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') submit();
            else if (e.key === 'Escape') finish(null);
          });
        }
        _askPending = resolve;
        var inp = modal.querySelector('#fl-mfa-code');
        inp.value = '';
        modal.querySelector('#fl-mfa-msg').textContent = (state && state.error) ? String(state.error) : '';
        modal.classList.add('open');
        setTimeout(function () { try { inp.focus(); } catch (e) {} }, 30);
      } catch (e) { _askPending = null; resolve(null); }
    });
  }

  // ── DEMO-ENVIRONMENT banner inside drill-in artifacts (Tier-2 backlog #1) ──
  // The shell shows its own SAMPLE banner (app.js), but that can't reach drill-in iframes. When a
  // demo/synthetic account is signed in, mount an amber "DEMO ENVIRONMENT" banner atop the artifact
  // (.art-wrap). Self-mounting here so every artifact that already loads fl-auth gets it for free —
  // no per-tile wiring. Keyed off the same email rule as the shell's isDemoAccount().
  function _isDemoEmail() {
    var e = (email() || '').toLowerCase();
    return !!e && (e === 'demo@foundationlayerhq.com' || /@prebash\.foundationlayerhq\.com$/.test(e));
  }
  function _mountDemoBanner() {
    try {
      if (!_isDemoEmail()) return;
      var w = document.querySelector('.art-wrap');
      if (!w || w.querySelector('.fl-demo-banner')) return;
      var d = document.createElement('div');
      d.className = 'preview-banner fl-demo-banner';
      d.setAttribute('role', 'note');
      d.style.cssText = 'background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.45);color:#f6c453';
      d.innerHTML = '🧪 <b>DEMO ENVIRONMENT</b> — sample data for walkthrough, <b>not real figures</b>.';
      w.insertBefore(d, w.firstChild);
    } catch (e) {}
  }
  // ── "Report an issue" control (bug-capture loop, schema_patch_017) ──
  // One small persistent button in the TOP window (skipped inside drill-in iframes, so there's
  // exactly one — it floats above the drill-in overlay and is reachable on every screen). Opens a
  // tiny form (severity + free-text) with context/route/user-agent auto-captured, and POSTs via
  // flFeedback. HONEST STATES: a failed send shows an error AND preserves the tester's text — it is
  // never silently dropped. Shown only to a signed-in tester (feedback needs a JWT). startApp()
  // calls flAuth.mountReportButton() after an in-window login; focus/storage retries cover other
  // paths. Cross-tenant scoping is enforced server-side (owner-scoped RLS + route).
  function _reportCtx() {
    try {
      var t = document.querySelector('.ptitle');                 // the open drill-in's title, if any
      if (t && t.textContent && t.textContent.trim()) return t.textContent.trim();
      if (document.title) return document.title.trim();
    } catch (e) {}
    return 'dashboard';
  }
  function _mountReportButton() {
    try {
      if (typeof document === 'undefined' || !document.body) return;
      if (window.top !== window.self) return;                    // top window only (one button)
      if (!token()) return;                                      // signed-in testers only
      if (document.getElementById('fl-report-btn')) return;      // mount once

      var style = document.createElement('style');
      style.textContent =
        '#fl-report-btn{position:fixed;right:16px;bottom:16px;z-index:2147483000;' +
          'background:#1f2937;color:#e5e7eb;border:1px solid rgba(148,163,184,.4);border-radius:999px;' +
          'padding:9px 14px;font:600 13px/1 system-ui,-apple-system,sans-serif;cursor:pointer;' +
          'box-shadow:0 4px 14px rgba(0,0,0,.35)}' +
        '#fl-report-btn:hover{background:#374151}' +
        '#fl-report-modal{position:fixed;inset:0;z-index:2147483001;display:none;' +
          'align-items:flex-end;justify-content:flex-end;background:rgba(0,0,0,.35)}' +
        '#fl-report-modal.open{display:flex}' +
        '#fl-report-card{background:#0f172a;color:#e5e7eb;border:1px solid rgba(148,163,184,.35);' +
          'border-radius:14px;margin:0 16px 74px 16px;padding:16px;width:min(360px,92vw);' +
          'box-shadow:0 12px 40px rgba(0,0,0,.5);font:14px system-ui,-apple-system,sans-serif}' +
        '#fl-report-card h3{margin:0 0 10px;font-size:15px}' +
        '#fl-report-card label{display:block;font-size:12px;color:#9ca3af;margin:8px 0 4px}' +
        '#fl-report-card select,#fl-report-card textarea{width:100%;box-sizing:border-box;background:#111827;' +
          'color:#e5e7eb;border:1px solid rgba(148,163,184,.35);border-radius:8px;padding:8px;' +
          'font:14px system-ui,-apple-system,sans-serif}' +
        '#fl-report-card textarea{min-height:88px;resize:vertical}' +
        '#fl-report-row{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}' +
        '#fl-report-row button{border-radius:8px;padding:8px 14px;font:600 13px system-ui;cursor:pointer;' +
          'border:1px solid transparent}' +
        '#fl-report-cancel{background:transparent;color:#9ca3af;border-color:rgba(148,163,184,.35)}' +
        '#fl-report-send{background:#2563eb;color:#fff}' +
        '#fl-report-send[disabled]{opacity:.6;cursor:default}' +
        '#fl-report-msg{margin-top:10px;font-size:12.5px;min-height:16px}' +
        '#fl-report-msg.ok{color:#34d399}#fl-report-msg.err{color:#f87171}';
      document.head.appendChild(style);

      var btn = document.createElement('button');
      btn.id = 'fl-report-btn'; btn.type = 'button';
      btn.setAttribute('aria-haspopup', 'dialog');
      btn.textContent = '🐞 Report an issue';

      var modal = document.createElement('div');
      modal.id = 'fl-report-modal';
      modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true');
      modal.innerHTML =
        '<div id="fl-report-card">' +
          '<h3>Report an issue</h3>' +
          '<label for="fl-report-sev">What kind?</label>' +
          '<select id="fl-report-sev">' +
            '<option value="bug">Something’s broken (bug)</option>' +
            '<option value="blocker">I’m blocked (can’t continue)</option>' +
            '<option value="confusing">Confusing / unclear</option>' +
            '<option value="idea">Idea / suggestion</option>' +
          '</select>' +
          '<label for="fl-report-body">Tell us what happened</label>' +
          '<textarea id="fl-report-body" placeholder="What did you expect, and what happened instead?"></textarea>' +
          '<div id="fl-report-msg" role="status"></div>' +
          '<div id="fl-report-row">' +
            '<button id="fl-report-cancel" type="button">Cancel</button>' +
            '<button id="fl-report-send" type="button">Send</button>' +
          '</div>' +
        '</div>';

      document.body.appendChild(btn);
      document.body.appendChild(modal);

      var bodyEl = modal.querySelector('#fl-report-body');
      var sevEl = modal.querySelector('#fl-report-sev');
      var msgEl = modal.querySelector('#fl-report-msg');
      var sendBtn = modal.querySelector('#fl-report-send');

      function openModal() {
        msgEl.className = ''; msgEl.textContent = '';
        modal.classList.add('open');
        setTimeout(function () { try { bodyEl.focus(); } catch (e) {} }, 30);
      }
      function closeModal() { modal.classList.remove('open'); }

      btn.addEventListener('click', openModal);
      modal.querySelector('#fl-report-cancel').addEventListener('click', closeModal);
      modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && modal.classList.contains('open')) closeModal();
      });

      sendBtn.addEventListener('click', async function () {
        var body = (bodyEl.value || '').trim();
        var sev = sevEl.value || 'bug';
        msgEl.className = ''; msgEl.textContent = '';
        if (!body) { msgEl.className = 'err'; msgEl.textContent = 'Please describe the issue first.'; return; }
        if (!window.flFeedback) {
          msgEl.className = 'err';
          msgEl.textContent = 'Reporting is unavailable right now — your text is kept.';
          return;
        }
        sendBtn.disabled = true; msgEl.textContent = 'Sending…';
        var res = await flFeedback.submit({
          severity: sev, body: body, context: _reportCtx(),
          route: (location.pathname + location.hash) || location.href,
          user_agent: navigator.userAgent,
        });
        sendBtn.disabled = false;
        if (res && res.id) {
          msgEl.className = 'ok';
          msgEl.textContent = 'Thanks — logged. TARS will see this.';
          bodyEl.value = '';                                     // clear only on confirmed success
          setTimeout(closeModal, 1200);
        } else {
          // Honest failure — DO NOT clear the textarea; the tester keeps their words.
          var expiredSession = !!(window.flApi && flApi.authExpired && flApi.authExpired());
          msgEl.className = 'err';
          msgEl.textContent = expiredSession
            ? 'Your session expired — sign in again; your text is saved here.'
            : 'Couldn’t send just now — your text is saved here. Try again.';
        }
      });
    } catch (e) {}
  }

  // ── the control that performs "sign in", on every sign-in card ──
  // A tile that finds no session draws a card headed SIGN IN REQUIRED or SESSION EXPIRED that tells the person
  // to "sign in to the Command Center" — and, until now, gave them nothing to press. Every tile draws that card
  // the same way (a .section-label carrying one of those two headings, inside the card), so the button is added
  // HERE, once, for all of them. A tile is an <iframe>: it cannot show the board's sign-in form itself, so the
  // button asks the board for it; opened on its own, it goes to the board. Once a session is back (signed in on
  // the board, or in another tab) the same button reads "Continue" and reloads the tile — nothing reloads by
  // itself, so whatever the card says about a change in flight stays on screen until the person moves on.
  var _ROOT = (function () {
    try { return new URL('../', document.currentScript.src).href; } catch (e) { return '/'; }
  })();
  function _signInPressed() {
    if (token()) { location.reload(); return; }
    try {
      var p = window.parent;
      if (p && p !== window) {
        // A board that was already open before this button existed has nothing listening for the request, and
        // the button would do nothing. Ask only a board that can answer; otherwise load the current board over
        // the old one, which then shows the form itself.
        var able = false;
        try { able = typeof p.requestSignIn === 'function'; } catch (e) {}
        if (able) { p.postMessage({ type: 'tcc:signin:request' }, location.origin); return; }
        try { window.top.location.href = _ROOT; return; } catch (e) {}
      }
    } catch (e) {}
    location.href = _ROOT;
  }
  function _dressSignInCards() {
    try {
      var back = !!token();
      var want = back ? 'Continue' : 'Sign in';
      var wantNote = back ? 'You are signed in again.' : '';
      var labels = document.querySelectorAll('.section-label');
      for (var i = 0; i < labels.length; i++) {
        var t = (labels[i].textContent || '').replace(/\s+/g, ' ').trim();
        if (t !== 'SIGN IN REQUIRED' && t !== 'SESSION EXPIRED') continue;
        var box = labels[i].parentNode;
        if (!box || !box.querySelector || !box.setAttribute) continue;
        // Some tiles draw this card for a person who IS signed in and has simply been refused that kind of
        // record. There, nothing this button could do is true: "Sign in" has nothing to do, and "Continue — you
        // are signed in again" would be false and would reload into the same card for ever. So the card gets
        // the button only if it has been seen with nobody signed in; otherwise it is left exactly as it was.
        if (!back) box.setAttribute('data-fl-signed-out-seen', '1');
        else if (!box.hasAttribute('data-fl-signed-out-seen')) continue;
        var btn = box.querySelector('[data-fl-signin]');
        if (!btn) {
          var row = document.createElement('div');
          row.className = 'fl-signin-row';
          row.style.cssText = 'margin-top:12px;display:flex;align-items:center;gap:10px;flex-wrap:wrap';
          btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn primary';
          btn.setAttribute('data-fl-signin', '');
          btn.addEventListener('click', _signInPressed);
          var note = document.createElement('span');
          note.className = 'small';
          note.setAttribute('data-fl-signin-note', '');
          row.appendChild(btn);
          row.appendChild(note);
          box.appendChild(row);
        }
        if (btn.textContent !== want) btn.textContent = want;
        var n = box.querySelector('[data-fl-signin-note]');
        if (n && n.textContent !== wantNote) n.textContent = wantNote;
      }
    } catch (e) {}
  }
  function _watchSignInCards() {
    try {
      if (!document.querySelector('.art-wrap')) return;        // tiles only (same test as the demo banner); never the board
      _dressSignInCards();
      if (typeof MutationObserver === 'undefined' || !document.body) return;
      // re-dressing changes nothing once a card has its button, so this settles after one extra pass
      new MutationObserver(_dressSignInCards).observe(document.body, { childList: true, subtree: true, characterData: true });
    } catch (e) {}
  }

  if (typeof document !== 'undefined') {
    var _mountAll = function () { _mountDemoBanner(); _mountReportButton(); _watchSignInCards(); };
    if (document.readyState !== 'loading') _mountAll();
    else document.addEventListener('DOMContentLoaded', _mountAll);
    // The report button needs a session; if the tester signs in without a full reload, retry.
    window.addEventListener('focus', _mountReportButton);
    // A tile opened by its own address — the top window, not the board's frame — presents the account it was opened
    // as, and nothing in it asked whether that is still the account signed in: it kept the first person's list on
    // screen, and a record saved there went to the account actually signed in. When another window signs in a
    // DIFFERENT account (fl_auth_email changes to another address), the page is reloaded, as the board is. The same
    // person signing in again is not a change, and neither is a sign-out: the card, and whatever it says about a
    // change in flight, stays until the person moves on ("Continue").
    var _openedAs = (email() || '').trim().toLowerCase();
    window.addEventListener('storage', function (e) {
      if (!e || e.key === 'fl_auth_token' || e.key === null) { _mountReportButton(); _dressSignInCards(); }
      if (e && e.key === 'fl_auth_email' && _openedAs && document.querySelector('.art-wrap')) {
        var now = (e.newValue || '').trim().toLowerCase(), top = false;
        try { top = window.top === window.self; } catch (err) {}
        if (top && now && now !== _openedAs) location.reload();
      }
    });
  }
})();
