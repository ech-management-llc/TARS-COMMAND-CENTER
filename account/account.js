/* account/account.js — the signed-in person's own Account page (W3-11).

   Four things, all for the person's OWN account, all through window.flAuth (shared/fl-auth.js), which talks only to
   the sign-in service (Supabase Auth). Nothing here calls the FL API, and no code, secret or password is ever sent
   anywhere else:
     (a) who is signed in, and whether two-step sign-in is on
     (b) change password
     (c) sign out everywhere
     (d) two-step sign-in: set up an authenticator app, or remove it

   Every string that came from a server goes through esc() before it reaches innerHTML; messages are written with
   textContent. The QR picture is shown only when the server sent an inline SVG data address. */
(function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // fl-auth.js hands back the server's own words already escaped (so any caller that writes them as markup is
  // safe). This page writes messages as plain text, so the five entities are turned back into characters first.
  function unesc(s) {
    return String(s == null ? '' : s).replace(/&(amp|lt|gt|quot|#39);/g, function (m, e) {
      return { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[e];
    });
  }

  var WORDS = {
    session_expired: 'Your sign-in has run out. Sign in to the Command Center again, then come back here.',
    network: 'Could not reach the sign-in service. Check your connection and try again.',
    not_configured: 'Sign-in is not set up on this page.',
    wrong_code: 'That code did not work. Check the time on your phone and try again.',
    too_short: 'Password must be at least 8 characters.',
    code_needed: 'Type the 6-digit code from your authenticator app.',
    not_enabled: 'Two-step sign-in is not turned on for this service yet.',
    rate_limited: 'Too many tries. Wait a minute, then try again.',
  };
  var REAUTH_PW = 'For safety, sign out, sign back in, then change your password straight away.';
  var REAUTH_MFA = 'For safety, sign out, sign back in with your code, then remove it straight away.';
  var SIGNED_OUT_ALL = 'Every device has been signed out. A device that is open right now can keep working for up ' +
    'to an hour, until its current pass runs out.';
  var SIGNED_OUT_LOCAL = 'This browser is signed out, but the other devices could not be reached. Try again when ' +
    'you are back online.';
  var SIGNED_OUT_EXPIRED = 'This browser is signed out, but your sign-in had already run out, so the other devices ' +
    'could not be signed out. Sign in again, then repeat this.';

  function words(err) {
    if (!err) return '';
    return WORDS[err] || unesc(err);
  }

  function $(id) { return document.getElementById(id); }
  function setMsg(el, cls, text) {
    if (!el) return;
    el.className = 'acct-msg' + (cls ? ' ' + cls : '');
    el.textContent = text || '';
  }
  function notice(cls, text) { setMsg($('acct-notice'), cls, text); }
  function auth() { return window.flAuth || null; }

  // ── signed out ──
  function renderSignedOut(root) {
    root.innerHTML =
      '<div class="acct-card" id="acct-signed-out">' +
        '<h2>Sign in to the Command Center first</h2>' +
        '<p>This page shows your own account, so it needs you signed in.</p>' +
        '<p><a href="../">Go to the Command Center</a></p>' +
      '</div>';
  }

  // ── signed in ──
  function renderSignedIn(root) {
    var a = auth();
    root.innerHTML =
      '<section class="acct-card" id="acct-who">' +
        '<h2>Signed in as <span id="acct-email">' + esc(a.email() || 'this account') + '</span></h2>' +
        '<p id="acct-mfa-state">Two-step sign-in: checking…</p>' +
      '</section>' +

      '<section class="acct-card" id="acct-pw">' +
        '<h2>Change password</h2>' +
        '<label for="acct-pw1">New password</label>' +
        '<input id="acct-pw1" type="password" autocomplete="new-password" placeholder="at least 8 characters">' +
        '<label for="acct-pw2">Type it again</label>' +
        '<input id="acct-pw2" type="password" autocomplete="new-password">' +
        '<div class="acct-row"><button id="acct-pw-go" class="gate-btn primary" type="button">Change password</button></div>' +
        '<div id="acct-pw-msg" class="acct-msg" role="status"></div>' +
      '</section>' +

      '<section class="acct-card" id="acct-out">' +
        '<h2>Sign out everywhere</h2>' +
        '<p>Signs this account out on every phone, tablet and computer, including this one.</p>' +
        '<div class="acct-row" id="acct-out-ask"><button id="acct-out-go" class="gate-btn" type="button">Sign out everywhere</button></div>' +
        '<div class="acct-row hide" id="acct-out-confirm">' +
          '<button id="acct-out-yes" class="gate-btn primary" type="button">Yes, sign out every device</button>' +
          '<button id="acct-out-no" class="gate-btn" type="button">Keep me signed in</button>' +
        '</div>' +
        '<div id="acct-out-msg" class="acct-msg" role="status"></div>' +
      '</section>' +

      '<section class="acct-card" id="acct-mfa">' +
        '<h2>Two-step sign-in</h2>' +
        '<p>After your password, sign-in also asks for a 6-digit code from an authenticator app on your phone.</p>' +
        '<div id="acct-factors"></div>' +
        '<div class="acct-row" id="acct-mfa-start"><button id="acct-mfa-go" class="gate-btn primary" type="button">Set up two-step sign-in</button></div>' +
        '<div id="acct-enroll" class="hide"></div>' +
        '<div id="acct-mfa-msg" class="acct-msg" role="status"></div>' +
      '</section>';

    wirePassword();
    wireSignOutAll();
    wireMfa();
    return refreshMfa();
  }

  // The set-up button is shown only when no factor is active AND no enrolment is open on this page, so one click
  // cannot start a second, stray enrolment while the first is still waiting for its code.
  var enrollingId = null, enrollBusy = false;
  var canStart = true;
  function showStart(allowed) {
    if (allowed !== undefined) canStart = allowed;
    var start = $('acct-mfa-start'), go = $('acct-mfa-go');
    var show = canStart && !enrollingId && !enrollBusy;
    if (start) start.className = show ? 'acct-row' : 'acct-row hide';
    if (go) go.disabled = !show;
  }
  function closeEnroll() {
    enrollingId = null;
    var box = $('acct-enroll');
    if (box) { box.className = 'hide'; box.innerHTML = ''; }
    showStart();
  }

  // (a) + (d) the factor list and the on/off line
  function refreshMfa() {
    var a = auth();
    var stateEl = $('acct-mfa-state'), list = $('acct-factors');
    var p = (a.mfa && a.mfa.listFactors) ? a.mfa.listFactors() : Promise.resolve({ error: 'not_configured' });
    return Promise.resolve(p).then(function (factors) {
      var level = a.aal ? a.aal() : null;
      if (!Array.isArray(factors)) {
        if (stateEl) {
          stateEl.textContent = level === 'aal2' ? 'Two-step sign-in: on (this sign-in used your code)'
            : 'Two-step sign-in: could not check. ' + words(factors && factors.error);
        }
        if (list) list.innerHTML = '';
        return;
      }
      var verified = factors.filter(function (f) { return f.status === 'verified'; });
      var on = verified.length > 0 || level === 'aal2';
      if (stateEl) {
        stateEl.textContent = 'Two-step sign-in: ' + (on ? 'on' : 'off') +
          (on && level === 'aal2' ? ' (this sign-in used your code)' : '');
      }
      if (list) {
        list.innerHTML = factors.map(function (f) {
          var label = f.status === 'verified' ? 'Active' : 'Set-up not finished';
          return '<div class="acct-factor"><span>' + esc(f.friendly_name || 'Authenticator app') + ' · ' + esc(label) +
            '</span><button class="gate-btn" type="button" data-remove="' + esc(f.id) + '">Remove</button></div>';
        }).join('');
      }
      showStart(!verified.length);
    });
  }

  // (b) change password
  function wirePassword() {
    var go = $('acct-pw-go'), msg = $('acct-pw-msg');
    go.addEventListener('click', function () {
      var p1 = $('acct-pw1').value || '', p2 = $('acct-pw2').value || '';
      if (p1.length < 8) { setMsg(msg, 'err', WORDS.too_short); return; }
      if (p1 !== p2) { setMsg(msg, 'err', 'The two passwords do not match.'); return; }
      go.disabled = true; setMsg(msg, '', 'Saving…');
      return Promise.resolve(auth().changePassword(p1)).then(function (r) {
        go.disabled = false;
        if (r && r.ok) {
          $('acct-pw1').value = ''; $('acct-pw2').value = '';
          setMsg(msg, 'ok', 'Password changed.');
          return;
        }
        var e = r && r.error;
        setMsg(msg, 'err', e === 'reauth_needed' ? REAUTH_PW
          : WORDS[e] || ('Could not change the password: ' + unesc(e || 'unknown problem')));
      });
    });
  }

  // (c) sign out everywhere
  function wireSignOutAll() {
    var ask = $('acct-out-ask'), confirmRow = $('acct-out-confirm');
    $('acct-out-go').addEventListener('click', function () {
      ask.className = 'acct-row hide'; confirmRow.className = 'acct-row';
    });
    $('acct-out-no').addEventListener('click', function () {
      ask.className = 'acct-row'; confirmRow.className = 'acct-row hide';
    });
    $('acct-out-yes').addEventListener('click', function () {
      $('acct-out-yes').disabled = true;
      return Promise.resolve(auth().signOutAll()).then(function (r) {
        if (r && r.ok) {
          notice(r.revoked ? 'ok' : 'err', r.revoked ? SIGNED_OUT_ALL
            : r.reason === 'session_expired' ? SIGNED_OUT_EXPIRED : SIGNED_OUT_LOCAL);
          render();
          return;
        }
        $('acct-out-yes').disabled = false;
        setMsg($('acct-out-msg'), 'err', words(r && r.error) || 'Could not sign out.');
      });
    });
  }

  // (d) two-step sign-in: set up, finish, remove
  function wireMfa() {
    var msg = $('acct-mfa-msg');
    $('acct-mfa-go').addEventListener('click', function () {
      if (enrollBusy || enrollingId) return;
      enrollBusy = true; showStart();
      setMsg(msg, '', 'Starting…');
      // Date and time to the second, so a second set-up (after a reload) does not clash with an unfinished one's name.
      var name = 'Authenticator ' + new Date().toISOString().slice(0, 19).replace('T', ' ');
      return Promise.resolve(auth().mfa.enroll(name)).then(function (r) {
        enrollBusy = false;
        if (!r || r.error) {
          setMsg(msg, 'err', r && r.error === 'reauth_needed' ? REAUTH_MFA : words(r && r.error) || 'Could not start.');
        } else {
          setMsg(msg, '', '');
          showEnroll(r);
        }
        // List what the service now holds, so an unfinished set-up shows with its Remove button straight away.
        return refreshMfa();
      });
    });
    $('acct-factors').addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-remove]') : null;
      if (!b) return;
      var id = b.getAttribute('data-remove');
      b.disabled = true;
      return Promise.resolve(auth().mfa.unenroll(id)).then(function (r) {
        b.disabled = false;
        if (r && r.ok) {
          if (id === enrollingId) closeEnroll();
          setMsg(msg, 'ok', 'Removed. Sign-in no longer asks for a code from that app.');
          return refreshMfa();
        }
        var err = r && r.error;
        setMsg(msg, 'err', err === 'reauth_needed' ? REAUTH_MFA : words(err) || 'Could not remove it.');
      });
    });
  }

  function showEnroll(r) {
    var box = $('acct-enroll'), msg = $('acct-mfa-msg');
    enrollingId = r.id;
    showStart();
    box.className = '';
    box.innerHTML =
      '<p>1. Open your authenticator app and scan this picture.</p>' +
      '<div id="acct-qr-slot"></div>' +
      '<p>Can’t scan? Type this key into the app instead:</p>' +
      '<div class="acct-secret" id="acct-secret"></div>' +
      '<label for="acct-code">2. Type the 6-digit code the app shows</label>' +
      '<input id="acct-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6">' +
      '<div class="acct-row"><button id="acct-code-go" class="gate-btn primary" type="button">Turn on two-step sign-in</button></div>';
    var slot = $('acct-qr-slot');
    var qr = String(r.qr_code || '');
    if (qr.indexOf('data:image/svg+xml') === 0) {
      var wrap = document.createElement('div');
      wrap.className = 'acct-qr';
      var img = document.createElement('img');
      img.setAttribute('alt', 'QR code for your authenticator app');
      img.setAttribute('src', qr);
      wrap.appendChild(img);
      slot.appendChild(wrap);
    } else {
      var note = document.createElement('p');
      note.textContent = 'The picture could not be shown here. Use the key below instead.';
      slot.appendChild(note);
    }
    $('acct-secret').textContent = String(r.secret || '');
    var factorId = r.id;
    $('acct-code-go').addEventListener('click', function () {
      var code = String($('acct-code').value || '').replace(/\s+/g, '');
      if (!/^\d{6}$/.test(code)) { setMsg(msg, 'err', WORDS.code_needed); return; }
      $('acct-code-go').disabled = true;
      return Promise.resolve(auth().mfa.verifyEnroll(factorId, code)).then(function (v) {
        $('acct-code-go').disabled = false;
        if (v && v.ok) {
          closeEnroll();
          setMsg(msg, 'ok', 'Two-step sign-in is on. From now on, signing in also asks for a code from your app.');
          return refreshMfa();
        }
        setMsg(msg, 'err', words(v && v.error) || 'Could not turn it on.');
      });
    });
  }

  function render() {
    var root = $('acct-root');
    if (!root) return Promise.resolve();
    var a = auth();
    if (!a || !a.token || !a.token()) {
      renderSignedOut(root);
      // the owner's "Your data" section (account-data.js) goes away too, with its controls (W6-INT review RB-2)
      if (window.flAccountData && window.flAccountData.signedOut) window.flAccountData.signedOut();
      return Promise.resolve();
    }
    return renderSignedIn(root);
  }

  window.flAccount = { render: render, esc: esc };
  if (typeof document !== 'undefined') {
    if (document.readyState !== 'loading') render();
    else document.addEventListener('DOMContentLoaded', render);
  }
})();
