/* ════════════════════════════════════════════════════════════════
   fl-text-tars.js — Text-TARS add-on surface + self-serve setup wizard (Lane 3 A2)
   - Renders the add-on card: real entitlement state from GET /api/entitlements
     (server-enforced — never localStorage; TD-110).
   - Not active -> "what you'll need" checklist + Enable. Enable follows a Stripe Checkout link
     only when window.FL_BILLING_LIVE === true (never set; KEEP-GATED, W1-13). Off -> plain
     "not turned on yet, nothing was charged" and no server call.
   - Active -> wizard: (1) connect Twilio, (2) register team phones (each syncs the
     per-seat Stripe quantity), (3) test (talks to the same L0 advisor the texts reach).
     Steps 1 and 2 ask the server through flApi.callX (W2-30), so a full list (409), a refusal
     (403) and a server that does not answer each get their own plain words, and a registered
     phone is shown by its last four digits only, the way the Connections screen shows it.
   - Honest fallbacks: signed out -> prompt sign-in; an endpoint returning null ->
     plain "not available / sign in" — never a fabricated subscription/seat state.
   Mount: FLTextTars.mount(elementOrId).
   ════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function authed() { return !!(window.flApi && flApi.authed && flApi.authed()); }

  // KEEP-GATED (W1-13): the board follows a Stripe checkout link only when the page has been
  // switched live on purpose (window.FL_BILLING_LIVE === true, set nowhere in this repo) AND the
  // link really points at Stripe Checkout. The server keeps its own billing_checkout_enabled
  // switch; this is the second, independent lock on the browser side.
  var CHECKOUT_ORIGIN = 'https://checkout.stripe.com';
  function checkoutTarget(res, win) {
    win = win || window;
    if (!win || win.FL_BILLING_LIVE !== true) return null;
    if (!res || typeof res.checkout_url !== 'string') return null;
    try {
      return new URL(res.checkout_url).origin === CHECKOUT_ORIGIN ? res.checkout_url : null;
    } catch (e) { return null; }
  }

  var CHECKLIST = [
    'A Twilio account + a phone number you own (BYO — telecom is billed to you by Twilio).',
    'A2P 10DLC registration on that number (US carrier requirement; allow a few days lead time).',
    'Your Twilio Account SID + Auth Token (pasted in step 1; stored encrypted, never shown again).',
  ];

  async function entitlement() {
    var rows = await window.flEntitlements.list();
    if (!Array.isArray(rows)) return null;            // null = signed out / error
    return rows.filter(function (r) { return r.feature === 'text_tars'; })[0]
           || { feature: 'text_tars', status: 'inactive', seats: 0 };
  }

  function row(el, html) { var d = document.createElement('div'); d.innerHTML = html; el.appendChild(d); return d; }

  // ── setup steps 1 and 2: status-carrying calls, plain words per answer (W2-30) ──
  // Every call goes through the shared authed path (flApi.callX) and always resolves to
  // { ok, status, data }: status 0 = no answer (server down, or the session is gone).
  var NO_ANSWER = { ok: false, status: 0, data: null };
  function api(method, path, body) {
    var a = window.flApi;
    if (!(a && typeof a.callX === 'function')) return Promise.resolve(NO_ANSWER);
    try {
      return Promise.resolve(a.callX(method, path, body)).then(
        function (r) { return (r && typeof r === 'object') ? r : NO_ANSWER; },
        function () { return NO_ANSWER; });
    } catch (e) { return Promise.resolve(NO_ANSWER); }
  }
  function detail(r) { var d = r && r.data && r.data.detail; return typeof d === 'string' ? d : ''; }

  // A phone is shown by its last four digits only (the Connections screen does the same).
  function lastFour(p) {
    var d = String(p == null ? '' : p).replace(/\D/g, '');
    return d.length >= 4 ? d.slice(-4) : '';
  }
  function maskPhone(p) {
    var end = lastFour(p);
    return end ? 'Phone ending in ' + end : 'Phone (number hidden)';
  }
  // What is typed -> the +1 format the server matches texts against; null when it cannot be read.
  // Same rule as the Connections screen, so one phone is never saved two ways.
  function toE164(raw) {
    var s = String(raw == null ? '' : raw).trim(), plus = s.charAt(0) === '+', d = s.replace(/\D/g, '');
    if (!plus && d.length === 10) return '+1' + d;
    if (!plus && d.length === 11 && d.charAt(0) === '1') return '+' + d;
    if (plus && d.length >= 8 && d.length <= 15) return '+' + d;
    return null;
  }

  var NOT_ACTIVE = 'Text-TARS is not active on this account';
  function listProblem(r) {
    if (r.status === 403) return 'Phones cannot be shown: ' + NOT_ACTIVE + '.';
    if (r.status === 0) return 'No answer from the server, so the phone list could not be loaded. Try again.';
    return 'The phone list could not be loaded just now (error ' + r.status + ').';
  }
  function addProblem(r) {
    if (r.status === 409) return 'The list is full. Remove a phone before adding another.';
    if (r.status === 403) return /tenant/i.test(detail(r))
      ? 'That phone can only be added for someone on your own team.'
      : 'Phones cannot be added: ' + NOT_ACTIVE + '.';
    if (r.status === 422) return 'That phone number was not accepted. Check it and try again.';
    if (r.status === 0) return 'No answer from the server, so the phone was not added. Try again.';
    return 'The phone could not be added just now (error ' + r.status + ').';
  }
  function removeProblem(r) {
    if (r.status === 403) return 'Phones cannot be removed: ' + NOT_ACTIVE + '.';
    if (r.status === 0) return 'No answer from the server, so the phone was not removed. Try again.';
    return 'The phone could not be removed just now (error ' + r.status + ').';
  }
  function twilioState(r) {
    if (r.ok) {
      var t = r.data || {}, end = lastFour(t.inbound_number);
      if (!end) return t.token_set ? 'Token saved. No Twilio number saved yet.' : 'Not connected yet.';
      return 'Connected: your number ending in ' + end + (t.token_set ? ' (token saved)' : ' (no token saved yet)');
    }
    if (r.status === 404) return 'Not connected yet.';
    if (r.status === 403) return 'Twilio cannot be set up here: ' + NOT_ACTIVE + '.';
    if (r.status === 0) return 'No answer from the server, so we cannot tell if Twilio is connected. Try again.';
    return 'Twilio could not be checked just now (error ' + r.status + ').';
  }
  function twilioSaveProblem(r) {
    if (r.status === 403) return 'Not saved: ' + NOT_ACTIVE + '.';
    if (r.status === 503) return 'Not saved: the server is not set up to keep the token safely yet.';
    if (r.status === 422) return 'Not saved: those details were not accepted. Check them and try again.';
    if (r.status === 0) return 'No answer from the server, so nothing was saved. Try again.';
    return 'Twilio could not be saved just now (error ' + r.status + '). Nothing was saved.';
  }

  async function mount(target) {
    var el = typeof target === 'string' ? document.getElementById(target) : target;
    if (!el) return;
    el.innerHTML = '<div class="tt-card"><h3>📱 Text-TARS <span class="pill">add-on</span></h3>'
      + '<p class="su-dim">Your crew texts your AI employee from the field — answers scoped to '
      + 'exactly their access, governed the same way your staff are. Per registered phone, per month.</p>'
      + '<div class="tt-body">Loading…</div></div>';
    var body = el.querySelector('.tt-body');
    if (!authed()) { body.innerHTML = 'Sign in to the Command Center to enable Text-TARS.'; return; }
    var ent = await entitlement();
    if (!ent) { body.innerHTML = 'Couldn’t load your add-on status — sign in again and retry.'; return; }
    if (ent.status === 'active') renderWizard(body, ent);
    else renderPaywall(body, ent);
  }

  function renderPaywall(body, ent) {
    var statusNote = ent.status === 'past_due'
      ? '<div class="tt-warn">Your subscription is past due — update billing to re-enable.</div>' : '';
    body.innerHTML = statusNote
      + '<div class="tt-status">Status: <b>' + esc(ent.status) + '</b></div>'
      + '<div class="tt-what"><b>What you’ll need</b><ul>'
      + CHECKLIST.map(function (c) { return '<li>' + esc(c) + '</li>'; }).join('')
      + '</ul></div>'
      + '<button type="button" class="echip on" id="tt-enable">Enable Text-TARS</button>'
      + '<div class="su-dim" id="tt-enable-msg"></div>';
    body.querySelector('#tt-enable').onclick = async function () {
      var msg = body.querySelector('#tt-enable-msg'); msg.textContent = 'Starting checkout…';
      if (window.FL_BILLING_LIVE !== true) {
        // switched off: ask the server nothing, charge nothing, say so plainly
        msg.textContent = 'Paying for Text-TARS online is not turned on yet. Nothing was charged. '
          + 'Ask Foundation Layer to turn it on for your account.';
        return;
      }
      var res = await window.flBilling.subscribe();
      var go = checkoutTarget(res, window);
      if (go) { window.location.href = go; return; }
      msg.textContent = 'Paying for Text-TARS online is not turned on yet. Nothing was charged. '
        + 'Ask Foundation Layer to turn it on for your account.';
    };
  }

  async function renderWizard(body, ent) {
    body.innerHTML = '<div class="tt-status">✅ Active · <b>' + esc(ent.seats || 0) + '</b> seat(s)</div>'
      + '<ol class="tt-wiz">'
      + '<li><b>Connect Twilio</b><div id="tt-tw"></div></li>'
      + '<li><b>Register team phones</b><div id="tt-nums"></div></li>'
      + '<li><b>Test</b><div id="tt-test"></div></li>'
      + '</ol>';
    renderTwilio(body.querySelector('#tt-tw'));
    renderNumbers(body.querySelector('#tt-nums'));
    renderTest(body.querySelector('#tt-test'));
  }

  function renderTwilio(el) {
    el.innerHTML = '<input class="setup-mini-in" id="tt-sid" placeholder="Twilio Account SID (AC…)">'
      + '<input class="setup-mini-in" id="tt-tok" placeholder="Twilio Auth Token (stored encrypted)">'
      + '<input class="setup-mini-in" id="tt-num" placeholder="Your Twilio number (+1…)">'
      + '<button type="button" class="echip" id="tt-tw-save">Save Twilio config</button>'
      + '<span class="su-dim" id="tt-tw-msg"></span>';
    var msg = el.querySelector('#tt-tw-msg'), touched = false;
    api('GET', '/api/sms/telephony').then(function (r) {
      if (!touched) msg.textContent = twilioState(r);   // a save in progress keeps its own words
    });
    el.querySelector('#tt-tw-save').onclick = async function () {
      touched = true;
      var sid = String(el.querySelector('#tt-sid').value || '').trim();
      var tok = String(el.querySelector('#tt-tok').value || '').trim();
      var rawNum = String(el.querySelector('#tt-num').value || '').trim();
      if (!sid && !tok && !rawNum) { msg.textContent = 'Fill in at least one box, then save.'; return; }
      // Only what was typed is sent: a box left empty keeps what is already saved (a blank sent
      // to the server would wipe the saved Account SID or number).
      var cfg = {};
      if (sid) cfg.twilio_account_sid = sid;
      if (tok) cfg.twilio_auth_token = tok;
      if (rawNum) {
        var num = toE164(rawNum);
        if (!num) {
          msg.textContent = 'Type your Twilio number in full with its area code, for example +1 and ten digits.';
          return;
        }
        cfg.inbound_number = num;
      }
      msg.textContent = 'Saving…';
      var r = await api('POST', '/api/sms/telephony', cfg);
      if (!r.ok) { msg.textContent = twilioSaveProblem(r); return; }
      el.querySelector('#tt-tok').value = '';   // never keep the token in the DOM
      msg.textContent = 'Saved.' + (tok ? ' The token is stored encrypted and is not shown again.' : '');
    };
  }

  function renderNumbers(el) {
    function say(t) { el.querySelector('#tt-nums-msg').textContent = t || ''; }
    // The list shows each phone by its last four digits; the full number never reaches the page.
    function refresh() {
      return api('GET', '/api/sms/numbers').then(function (r) {
        var box = el.querySelector('#tt-list');
        if (!r.ok) { box.innerHTML = '<div class="su-dim">' + esc(listProblem(r)) + '</div>'; return; }
        var list = Array.isArray(r.data) ? r.data : [];
        box.innerHTML = list.length
          ? list.map(function (n) {
              return '<div class="tt-num">' + esc(maskPhone(n && n.phone)) + ' <span class="su-dim">'
                + esc((n && n.label) || '') + '</span> <button type="button" class="echip" data-id="'
                + esc(n && n.id) + '">remove</button></div>'; }).join('')
          : '<div class="su-dim">No phones registered yet.</div>';
        el.querySelectorAll('[data-id]').forEach(function (b) {
          b.onclick = function () { return removeNumber(b.getAttribute('data-id')); };
        });
      });
    }
    async function removeNumber(id) {
      say('Removing…');
      var r = await api('DELETE', '/api/sms/numbers/' + encodeURIComponent(id));
      if (r.ok) say('Phone removed.');
      else if (r.status === 404) say('That phone was already removed.');
      else { say(removeProblem(r)); return; }           // not removed: the list stays as it is
      await refresh();
    }
    el.innerHTML = '<input class="setup-mini-in" id="tt-phone" placeholder="Team phone (+1…)">'
      + '<input class="setup-mini-in" id="tt-label" placeholder="Label (e.g. Foreman)">'
      + '<button type="button" class="echip" id="tt-add">Register phone</button>'
      + '<div class="su-dim">Each registered phone is one billed seat.</div>'
      + '<div class="su-dim" id="tt-nums-msg"></div><div id="tt-list"></div>';
    el.querySelector('#tt-add').onclick = async function () {
      var raw = String(el.querySelector('#tt-phone').value || '').trim(); if (!raw) return;
      var p = toE164(raw);
      if (!p) { say('Type the full phone number with its area code, for example +1 and ten digits.'); return; }
      var label = String(el.querySelector('#tt-label').value || '').trim();
      say('Adding…');
      var r = await api('POST', '/api/sms/numbers', { phone: p, label: label || null, scope: 'all' });
      if (!r.ok) { say(addProblem(r)); return; }         // what was typed stays, to try again
      el.querySelector('#tt-phone').value = ''; el.querySelector('#tt-label').value = '';
      say('Phone added (ending in ' + p.slice(-4) + ').');
      await refresh();
    };
    refresh();
  }

  function renderTest(el) {
    el.innerHTML = '<div class="su-dim">Ask the same advisor your texts will reach (web path, no '
      + 'live number needed):</div><input class="setup-mini-in" id="tt-q" placeholder="e.g. any open '
      + 'work orders?"><button type="button" class="echip" id="tt-go">Ask</button>'
      + '<div id="tt-ans" class="tt-ans"></div>';
    el.querySelector('#tt-go').onclick = async function () {
      var q = el.querySelector('#tt-q').value.trim(); if (!q) return;
      var ans = el.querySelector('#tt-ans'); ans.textContent = '…';
      var res = (window.flAgent && flAgent.authed && flAgent.authed())
        ? await window.flAgent.chat(q, { scope: 'all', hint: 'Text-TARS setup test' }, { scope: 'all' }) : null;
      ans.textContent = res && res.answer ? res.answer : 'Sign in to test the advisor.';
    };
  }

  window.FLTextTars = { mount: mount, checkoutTarget: checkoutTarget };
})();
