/* account/account-data.js — the account owner's "Your data" section on the Account page (W6-INT, item 6).

   Two things, for the OWNER of the account only:
     (a) Download my data: GET /api/tenant/export through window.flTenant.exportZip (shared/fl-api.js), saved as a zip
     (b) Close this account: POST /api/tenant/close through window.flTenant.close, behind a typed-name confirmation
         and a second "Yes, close it" step

   Who sees it: the section stays hidden until GET /api/tenant/status (flTenant.status) answers 200, which the server
   gives only to the account's owner. Nothing here reads a role saved in the browser and nothing here asks /api/me.
   A member (403), a sign-in with no account (409), genesis (422) and no answer at all (0) see nothing. A server that
   predates the routes (404) or could not answer (503) gets one plain line and no controls. A switched-off sign-in
   (403 access_switched_off: closing switches off the owner too) gets one plain line saying so and no controls.

   The account's name (W6-INT review RC-1): GET /api/tenant/status carries it as `name`, put on the page through
   textContent only (never through innerHTML, even escaped), and the Close button stays disabled until the typed text matches it exactly. A server that does not send
   the name yet falls back to "anything other than spaces"; either way the server compares the text exactly and a
   mismatch is answered 422 with nothing changed. `closable: false` (the protected account the server never closes)
   shows one plain line and no close control.

   Download and Close share one busy marker: while one runs, the other says to wait instead of doing nothing.

   After Close (review RC-2, owner ruling 2026-12-18): the server keeps GET /api/tenant/status and
   GET /api/tenant/export open for the owner of a closing account, so the owner can still download their data
   until the hold date. After Close the Download control stays, with a line saying it works until the hold date,
   and coming back shows the closing view with Download above the closing words. A closed account (past its hold)
   gets no Download and a line saying downloading is no longer available (ask support). A refused download or
   close for a switched-off sign-in gets the switched-off words (ask support).

   Every string that came from a server goes through esc() (all five characters) before it reaches innerHTML;
   messages are written with textContent. No inline handlers: every listener is added here. */
(function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function $(id) { return document.getElementById(id); }
  function setMsg(el, cls, text) {
    if (!el) return;
    el.className = 'acct-msg' + (cls ? ' ' + cls : '');
    el.textContent = text || '';
  }
  function focusEl(el) { if (el && el.focus) { try { el.focus(); } catch (e) {} } }

  // An ISO date from the server as a plain date ("January 12, 2027"); anything unreadable is shown as it came.
  function fmtDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    try { return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }); }
    catch (e) { return d.toISOString().slice(0, 10); }
  }

  var NOT_HERE = 'Downloading your data and closing the account are not available on this server yet.';
  var NO_ANSWER = 'Your data choices could not be loaded just now. Reload the page in a few minutes to try again.';
  var NEEDS_UPDATE = 'Closing the account needs a server update that has not been applied yet, so it cannot be ' +
    'done here today. Downloading your data still works.';

  var CANNOT_CLOSE = 'This account cannot be closed from here. Ask support if you need to close it.';
  var NO_DOWNLOAD = 'Downloading is no longer available for this account. If you need its data, ask support.';
  var SWITCHED_OFF = 'Your sign-in to this account has been switched off, so your data choices are not available. ' +
    'If the account is closing, ask support: they can reopen it during its hold period.';

  // busy: null, 'export' or 'close'. closeName: the account's exact name from the server (null when not sent).
  var state = { tenantId: null, busy: null, closeName: null, syncClose: null };

  function section() { return $('acct-data'); }
  function body() { return $('acct-data-body'); }
  function show() { var s = section(); if (s) s.className = 'acct-card'; }
  function hide() { var s = section(); if (s) s.className = 'acct-card hide'; }

  function line(text) {
    var b = body();
    if (!b) return;
    b.innerHTML = '<p id="acct-data-note" role="status"></p>';
    $('acct-data-note').textContent = text;
    show();
  }

  // The line shown with Download while the account is closing: it works until the hold date, and not after.
  function untilText(purgeAfter) {
    var when = fmtDate(purgeAfter);
    return when ? 'You can still download your data until ' + when + '. After that date downloading is no longer available.'
      : 'You can still download your data while the account is closing.';
  }

  // closing: true for a closing account, which adds the line saying Download works until the hold date.
  function downloadBlock(closing, purgeAfter) {
    return '<div id="acct-export">' +
        (closing ? '<p id="acct-download-until">' + esc(untilText(purgeAfter)) + '</p>' : '') +
        '<p>Download a zip file of every record in this account. Saved passwords, keys and other locked secrets ' +
        'are never unlocked: the file says [redacted: secret] in their place. Your stored documents come as links that work for a short time.</p>' +
        '<p>You can download once an hour.</p>' +
        '<div class="acct-row"><button id="acct-export-go" class="gate-btn primary" type="button">Download my data</button></div>' +
        '<div id="acct-export-msg" class="acct-msg" role="status"></div>' +
      '</div>';
  }

  function closeBlock(d) {
    var days = parseInt(d.grace_days, 10);
    var hold = days > 0 ? days + ' days' : 'a while';
    if (d.closure_enabled !== true) {
      return '<div id="acct-close"><h3>Close this account</h3><p id="acct-close-off">' + esc(NEEDS_UPDATE) + '</p></div>';
    }
    if (d.closable === false) {
      return '<div id="acct-close"><h3>Close this account</h3><p id="acct-close-off">' + esc(CANNOT_CLOSE) + '</p></div>';
    }
    var want = typeof d.name === 'string' && d.name !== '' ? d.name : null;
    return '<div id="acct-close">' +
        '<h3>Close this account</h3>' +
        '<p>Closing switches off every sign-in in this account at once, yours included. Your records are kept for ' +
        esc(hold) + ' after you close it. During that time the account can be reopened: ask support. After that, ' +
        'the records can be deleted for good.</p>' +
        '<p>Closing does not cancel your subscription, release your phone numbers or disconnect Google or your ' +
        'bank. After closing you will see how to do each of those.</p>' +
        '<p id="acct-close-first"><strong>Download your data first</strong> if you can. Closing switches off every ' +
        'sign-in in the account, but as its owner you can still download your data from this page while the ' +
        'account is closing, until its hold ends ' + esc(hold) + ' after closing. After that date downloading is no ' +
        'longer ' +
        'available here and support can help with the data.</p>' +
        '<p id="acct-close-fresh">Closing needs a sign-in from the last two minutes. If you signed in earlier, sign ' +
        'out, sign back in, then come straight back here.</p>' +
        (want
          ? '<label for="acct-close-name">To confirm, type the account’s name exactly as written here: ' +
            '<strong id="acct-close-want"></strong></label>'
          : '<label for="acct-close-name">To confirm, type the account’s name exactly as it is written</label>') +
        '<input id="acct-close-name" type="text" autocomplete="off" spellcheck="false" maxlength="300" ' +
          'aria-describedby="acct-close-msg">' +
        '<div class="acct-row" id="acct-close-ask"><button id="acct-close-go" class="gate-btn" type="button" disabled>' +
          'Close this account</button></div>' +
        '<div class="acct-row hide" id="acct-close-confirm">' +
          '<button id="acct-close-yes" class="gate-btn primary" type="button">Yes, close it now</button>' +
          '<button id="acct-close-no" class="gate-btn" type="button">Keep it open</button>' +
        '</div>' +
        '<div id="acct-close-msg" class="acct-msg" role="status"></div>' +
      '</div>';
  }

  function closingBlock(purgeAfter) {
    var when = fmtDate(purgeAfter);
    return '<div id="acct-closing">' +
        '<h3>This account is closing</h3>' +
        '<p>Every sign-in in it has been switched off; you, as its owner, can still download its data here.' +
        (when ? ' Its records are kept until <strong id="acct-purge-after">' + esc(when) + '</strong>.' : '') +
        ' To reopen it, ask support' + (when ? ' before then' : '') + '.</p>' +
      '</div>';
  }

  function renderStatus(d) {
    var b = body();
    if (!b) return;
    state.tenantId = d.tenant_id || null;
    state.closeName = typeof d.name === 'string' && d.name !== '' ? d.name : null;
    var st = String(d.status || 'active');
    // Download while the account is active or closing (owner ruling 2026-12-18); not once it is closed.
    var html;
    if (st === 'active') html = downloadBlock(false) + closeBlock(d);
    else if (st === 'closing') html = downloadBlock(true, d.purge_after) + closingBlock(d.purge_after);
    else html = '<div id="acct-closed"><h3>This account is closed</h3><p id="acct-no-download">' + esc(NO_DOWNLOAD) +
      '</p></div>';
    b.innerHTML = html;
    // the name goes in as text only (cross-repo contract): never through innerHTML
    var want = $('acct-close-want');
    if (want) want.textContent = state.closeName || '';
    show();
    wireExport();
    if (st === 'active' && d.closure_enabled === true && d.closable !== false) wireClose();
  }

  function wireExport() {
    var go = $('acct-export-go'), msg = $('acct-export-msg');
    if (!go) return;
    function done() {
      state.busy = null; go.disabled = false;
      if (state.syncClose) state.syncClose();
    }
    go.addEventListener('click', function () {
      if (state.busy === 'close') { setMsg(msg, 'err', 'Wait until the account has finished closing.'); return; }
      if (state.busy) return;
      state.busy = 'export'; go.disabled = true;
      setMsg(msg, '', 'Preparing your file… this can take a minute.');
      return Promise.resolve(window.flTenant.exportZip(state.tenantId)).then(function (r) {
        done();
        if (r && r.ok) setMsg(msg, 'ok', 'Your file ' + r.filename + ' is downloading.');
        else setMsg(msg, 'err', (r && r.message) || 'The download did not work. Try again.');
      }, function () {
        done();
        setMsg(msg, 'err', 'The download did not work. Try again.');
      });
    });
  }

  function wireClose() {
    var name = $('acct-close-name'), go = $('acct-close-go'), ask = $('acct-close-ask');
    var confirmRow = $('acct-close-confirm'), yes = $('acct-close-yes'), no = $('acct-close-no');
    var msg = $('acct-close-msg');
    function typed() { return String(name.value || ''); }
    // With the name from the server: an exact match (the server compares exactly, no trimming). Without it:
    // anything other than spaces, and the server's 422 is the check.
    function matches() { return state.closeName !== null ? typed() === state.closeName : typed().trim() !== ''; }
    function sync() { go.disabled = !matches(); }
    state.syncClose = sync;
    function askAgain() {
      confirmRow.className = 'acct-row hide'; ask.className = 'acct-row';
      name.disabled = false; sync();
    }
    name.addEventListener('input', function () { sync(); setMsg(msg, '', ''); });
    go.addEventListener('click', function () {
      if (go.disabled || !matches()) return;
      ask.className = 'acct-row hide'; confirmRow.className = 'acct-row';
      name.disabled = true;
      setMsg(msg, '', 'This switches off every sign-in in the account, yours too. Are you sure?');
      focusEl(no);   // the safe choice has the focus
    });
    no.addEventListener('click', function () {
      askAgain(); setMsg(msg, '', 'Nothing was changed.');
      focusEl(go.disabled ? name : go);
    });
    function exportBtn(disabled) { var e = $('acct-export-go'); if (e) e.disabled = disabled; }
    yes.addEventListener('click', function () {
      if (state.busy === 'export') {
        setMsg(msg, 'err', 'Wait for the download to finish, then press “Yes, close it now” again.');
        return;
      }
      if (state.busy) return;
      state.busy = 'close'; yes.disabled = true; no.disabled = true; exportBtn(true);
      setMsg(msg, '', 'Closing…');
      return Promise.resolve(window.flTenant.close(typed())).then(function (r) {
        state.busy = null; yes.disabled = false; no.disabled = false; exportBtn(false);
        if (r && r.ok) { renderClosed(r.data || {}); return; }
        askAgain();
        setMsg(msg, 'err', (r && r.message) || 'The account was not closed. Nothing was changed.');
        focusEl(r && r.status === 422 ? name : (go.disabled ? name : go));
      }, function () {
        state.busy = null; yes.disabled = false; no.disabled = false; exportBtn(false);
        askAgain();
        setMsg(msg, 'err', 'The account was not closed. Nothing was changed.');
      });
    });
  }

  function renderClosed(data) {
    var box = $('acct-close');
    if (!box) return;
    // Download stays: the server keeps it open for the owner of a closing account until the hold date (owner ruling
    // 2026-12-18). The Close controls are gone, so a later download has no close button to re-enable.
    state.syncClose = null;
    var ex = $('acct-export'), go = $('acct-export-go');
    if (ex && go && !$('acct-download-until')) {
      var p = document.createElement('p');
      p.id = 'acct-download-until';
      p.textContent = untilText(data.purge_after);
      ex.insertBefore(p, ex.firstChild);
    }
    var when = fmtDate(data.purge_after);
    var steps = Array.isArray(data.not_done) ? data.not_done : [];
    box.innerHTML =
      '<h3 id="acct-closed-h" tabindex="-1">The account is closing</h3>' +
      '<p>Every sign-in in this account is now switched off, including yours, except that you can still ' +
      'download your data with the button above.' +
      (when ? ' Your records are kept until <strong id="acct-purge-after">' + esc(when) + '</strong>.' : '') +
      ' To reopen the account, ask support' + (when ? ' before then' : '') + '.</p>' +
      (steps.length ? '<p>Still to do, because closing does not do these:</p><ul id="acct-not-done">' +
        steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ul>' : '');
    focusEl($('acct-closed-h'));
  }

  function load() {
    if (!section() || !body()) return Promise.resolve();
    var api = window.flApi, tenant = window.flTenant;
    if (!api || !tenant || !api.authed || !api.authed()) { hide(); return Promise.resolve(); }
    return Promise.resolve(tenant.status()).then(function (r) {
      if (r && r.ok && r.data && typeof r.data === 'object') { renderStatus(r.data); return; }
      var s = r ? r.status : 0;
      var detail = r && r.data && r.data.detail && typeof r.data.detail === 'object' ? r.data.detail : null;
      if (s === 403 && detail && detail.code === 'access_switched_off') line(SWITCHED_OFF);
      else if (s === 404) line(NOT_HERE);
      else if (s === 503) line(NO_ANSWER);
      else hide();   // 401/403/409/422/0: not the owner, or no answer, so nothing is shown
    }, function () { hide(); });
  }

  // The page's own sign-in part calls this when it shows "signed out" (e.g. after Sign out everywhere), so the
  // section and its controls go away with it (review RB-2).
  function signedOut() {
    var b = body();
    if (b) b.innerHTML = '';
    state.syncClose = null;
    hide();
  }

  window.flAccountData = { load: load, signedOut: signedOut, esc: esc };
  if (typeof document !== 'undefined') {
    if (document.readyState !== 'loading') load();
    else document.addEventListener('DOMContentLoaded', load);
  }
})();
