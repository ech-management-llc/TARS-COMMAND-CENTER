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
   - W5-05: under the wizard, the owner's "Outbound texts" (GET /api/sms/outbox/status, drafts, Send,
     Cancel, the read-only STOP list). Hidden on 403/404; switched off -> the plain off line.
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
    // W5-INT: buying is the account owner's (the server refuses anyone else). The SERVER's role answer
    // (flMe.read -> GET /api/me) decides; never a role saved in the browser. Only a definite non-owner
    // answer hides the button; an unreadable answer keeps it (the click asks nothing while switched off).
    if (window.flMe && typeof window.flMe.read === 'function') {
      Promise.resolve().then(function () { return window.flMe.read(); }).then(function (r) {
        var role = r && r.ok && r.data ? r.data.role : null;
        if (typeof role === 'string' && role && role !== 'owner') {
          var b = body.querySelector('#tt-enable');
          if (b && b.parentNode) b.parentNode.removeChild(b);
          var m = body.querySelector('#tt-enable-msg');
          if (m) m.textContent = 'Only the account owner can turn on Text-TARS.';
        }
      }, function () {});
    }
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
      + '</ol>'
      + '<div id="tt-out" class="tt-out"></div>';
    var outbox = renderOutbox(body.querySelector('#tt-out'));
    renderTwilio(body.querySelector('#tt-tw'));
    renderNumbers(body.querySelector('#tt-nums'), outbox.phones);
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

  function renderNumbers(el, onList) {
    function say(t) { el.querySelector('#tt-nums-msg').textContent = t || ''; }
    // The list shows each phone by its last four digits; the full number never reaches the page.
    function refresh() {
      return api('GET', '/api/sms/numbers').then(function (r) {
        var box = el.querySelector('#tt-list');
        if (!r.ok) { box.innerHTML = '<div class="su-dim">' + esc(listProblem(r)) + '</div>'; return; }
        var list = Array.isArray(r.data) ? r.data : [];
        if (typeof onList === 'function') onList(list);   // the Outbound texts picker uses the same list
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

  // ── W5-05: Outbound texts (the account owner's drafts, Send, Cancel, and who replied STOP) ──
  // Every route is owner-only on the server (403 for anyone else: the section is then hidden). While the
  // server switch sms_outbound_enabled is off a Send answers 503 sms_outbound_off and the text stays a
  // draft: that is shown as the plain off line, never as an error. A text goes out only when the owner
  // presses Send here; nothing on this page writes a "to" number (only the account's registered phones),
  // and every phone is shown by its last four digits.
  var OUT_MAX = 1400;
  var OUT_OFF = 'Outbound texting is off. Texts you write stay drafts until the account owner turns it on.';
  var OUT_REDIRECT = 'Proving run: every text goes to the test number.';
  var OUT_NEEDS_UPDATE = 'Outbound texts need a database update that has not been applied yet.';
  var OUT_OPTED_OUT = 'That phone has opted out of texts (it replied STOP). Only the texter can opt back in, by replying START.';
  var OUT_WORDS = { draft: 'Draft', sending: 'Sending', sent: 'Sent', failed: 'Not sent',
                    unknown: 'Not known whether it went out', cancelled: 'Cancelled' };
  function errCode(r) {
    var d = r && r.data && r.data.detail;
    return d && typeof d === 'object' && typeof d.error === 'string' ? d.error : '';
  }
  function outDraftProblem(r) {
    var c = errCode(r);
    if (r.status === 409 && c === 'recipient_opted_out') return 'Not saved. ' + OUT_OPTED_OUT;
    if (r.status === 404) return 'Not saved: that phone is no longer registered.';
    if (r.status === 503) return 'Not saved. ' + OUT_NEEDS_UPDATE;
    if (r.status === 422) return 'Not saved: that text was not accepted. Check it and try again.';
    if (r.status === 403) return 'Not saved: only the account owner can write texts.';
    if (r.status === 0) return 'No answer from the server, so the draft was not saved. Try again.';
    return 'The draft could not be saved just now (error ' + r.status + ').';
  }
  function outSendProblem(r) {
    var c = errCode(r);
    // The route's own codes (sms_outbound_off, sms_outbox_unavailable, not_a_draft) and the sender's refusal codes,
    // which the route passes through unchanged (sms_sender.REFUSALS: off, not_provisioned, opted_out, ...).
    if (r.status === 503 && (c === 'sms_outbound_off' || c === 'off')) return OUT_OFF;
    if (r.status === 503 && (c === 'sms_outbox_unavailable' || c === 'not_provisioned')) return OUT_NEEDS_UPDATE;
    if (r.status === 503) return 'Nothing was sent: the server is not ready to send texts yet. The text stays a draft.';
    if (r.status === 409 && c === 'not_a_draft') return 'That text is no longer a draft, so nothing was done.';
    if (r.status === 409 && (c === 'opted_out' || c === 'recipient_opted_out')) return 'Nothing was sent. ' + OUT_OPTED_OUT;
    if (r.status === 409 && c === 'no_telephony') return 'Nothing was sent: Twilio is not set up for this account yet. The text stays a draft.';
    if (r.status === 409 && c === 'not_registered') return 'Nothing was sent: that phone is no longer registered.';
    if (r.status === 409) return 'Nothing was sent. The text stays a draft.';
    if (r.status === 429) return 'Too many texts just now, so nothing was sent. Wait a little and press Send again; the text stays a draft.';
    if (r.status === 404) return 'That text was not found.';
    if (r.status === 403) return 'Only the account owner can send texts.';
    if (r.status === 0) return 'No answer from the server, so we cannot tell yet whether it went out. The list is read again; a text is never sent twice.';
    return 'The text could not be sent just now (error ' + r.status + ').';
  }
  function outSent(d) {
    d = d || {};
    if (d.status === 'sent') return 'Sent' + (d.redirected ? ' (to the test number)' : '') + '.';
    if (d.status === 'failed') return 'The text was not sent' + (d.error_code ? ' (code ' + String(d.error_code) + ')' : '') + '.';
    if (d.status === 'unknown') return 'Twilio did not say whether it went out. It is not sent again.';
    return 'Done.';
  }
  function outCancelProblem(r) {
    var c = errCode(r);
    if (r.status === 409 && c === 'not_a_draft') return 'That text is no longer a draft, so it was not cancelled.';
    if (r.status === 503) return OUT_NEEDS_UPDATE;
    if (r.status === 404) return 'That text was not found.';
    if (r.status === 0) return 'No answer from the server, so the draft was not cancelled. Try again.';
    return 'The draft could not be cancelled just now (error ' + r.status + ').';
  }
  function day(v) { var s = String(v == null ? '' : v); return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : ''; }

  function renderOutbox(el) {
    var phones = [], drawn = false;
    function q(sel) { return el.querySelector(sel); }
    function say(t) { var m = q('#tt-out-msg'); if (m) m.textContent = t || ''; }
    function fillPicker() {
      var sel = q('#tt-out-to'); if (!sel) return;
      var active = phones.filter(function (n) { return n && n.id && n.active !== false; });
      sel.innerHTML = active.length
        ? active.map(function (n) {
            return '<option value="' + esc(n.id) + '">' + esc(maskPhone(n.phone)) + (n.label ? ' · ' + esc(n.label) : '') + '</option>';
          }).join('')
        : '<option value="">No registered phone yet</option>';
    }
    function showOff() { var o = q('#tt-out-off'); if (o) { o.textContent = OUT_OFF; o.hidden = false; } }
    function refreshList() {
      return api('GET', '/api/sms/outbox?limit=25').then(function (r) {
        var box = q('#tt-out-list'); if (!box) return;
        if (!r.ok) {
          box.innerHTML = '<div class="su-dim">' + esc(r.status === 503 ? OUT_NEEDS_UPDATE
            : r.status === 0 ? 'No answer from the server, so the texts could not be loaded. Try again.'
            : 'The texts could not be loaded just now (error ' + r.status + ').') + '</div>';
          return;
        }
        var list = Array.isArray(r.data) ? r.data : [];
        box.innerHTML = list.length
          ? list.map(function (t) {
              t = t || {};
              var st = OUT_WORDS[t.status] || 'Status not known';
              var draft = t.status === 'draft';
              return '<div class="tt-out-row"><div><b>' + esc(st) + '</b> · ' + esc(maskPhone(t.to_phone))
                + (day(t.sent_at || t.created_at) ? ' <span class="su-dim">' + esc(day(t.sent_at || t.created_at)) + '</span>' : '')
                + (t.redirected ? ' <span class="su-dim">(went to the test number)</span>' : '') + '</div>'
                + '<div class="su-dim">' + esc(t.body) + '</div>'
                + (draft ? '<button type="button" class="echip on" data-out-send="' + esc(t.id) + '" data-out-to="'
                    + esc(lastFour(t.to_phone)) + '">Send</button> <button type="button" class="echip" data-out-cancel="'
                    + esc(t.id) + '">Cancel</button>' : '')
                + '</div>';
            }).join('')
          : '<div class="su-dim">No texts written yet.</div>';
        box.querySelectorAll('[data-out-send]').forEach(function (b) {
          b.onclick = function () { return sendOne(b.getAttribute('data-out-send'), b.getAttribute('data-out-to')); };
        });
        box.querySelectorAll('[data-out-cancel]').forEach(function (b) {
          b.onclick = function () { return cancelOne(b.getAttribute('data-out-cancel')); };
        });
      });
    }
    function refreshOptOuts() {
      return api('GET', '/api/sms/opt-outs').then(function (r) {
        var box = q('#tt-out-stops'); if (!box) return;
        if (!r.ok) {
          box.innerHTML = '<div class="su-dim">' + esc(r.status === 503 ? OUT_NEEDS_UPDATE
            : r.status === 0 ? 'No answer from the server, so the opt-out list could not be loaded.'
            : 'The opt-out list could not be loaded just now (error ' + r.status + ').') + '</div>';
          return;
        }
        var list = (Array.isArray(r.data) ? r.data : []).filter(function (o) { return o && o.opted_out === true; });
        box.innerHTML = list.length
          ? list.map(function (o) {
              return '<div class="tt-num">' + esc(maskPhone(o.phone)) + ' <span class="su-dim">replied STOP'
                + (day(o.opted_out_at) ? ' on ' + esc(day(o.opted_out_at)) : '') + '</span></div>';
            }).join('')
          : '<div class="su-dim">No one has replied STOP.</div>';
      });
    }
    async function sendOne(id, end) {
      if (typeof window.confirm === 'function'
          && !window.confirm('Send this text to the phone ending in ' + (end || '(hidden)') + '? A text cannot be called back.')) return;
      say('Sending…');
      var r = await api('POST', '/api/sms/outbox/' + encodeURIComponent(id) + '/send');
      if (r.ok) say(outSent(r.data));
      else {
        say(outSendProblem(r));
        if (r.status === 503 && (errCode(r) === 'sms_outbound_off' || errCode(r) === 'off')) showOff();
      }
      await refreshList();
    }
    async function cancelOne(id) {
      say('Cancelling…');
      var r = await api('POST', '/api/sms/outbox/' + encodeURIComponent(id) + '/cancel');
      if (r.ok) say('Draft cancelled. Nothing was sent.');
      else { say(outCancelProblem(r)); if (r.status !== 409) return; }
      await refreshList();
    }
    function draw(s) {
      drawn = true;
      el.innerHTML = '<h4>Outbound texts</h4>'
        + '<div class="tt-warn" id="tt-out-off"' + (s.outbound_enabled === true ? ' hidden' : '') + '>' + esc(OUT_OFF) + '</div>'
        + (s.redirect_active === true ? '<div class="su-dim">' + esc(OUT_REDIRECT) + '</div>' : '')
        + (s.telephony_configured === false ? '<div class="su-dim">Twilio is not set up yet (step 1), so a text cannot go out even when texting is on.</div>' : '')
        + '<div class="tt-out-compose"><select class="setup-mini-in" id="tt-out-to"></select>'
        + '<textarea class="setup-mini-in" id="tt-out-body" rows="3" placeholder="Your text"></textarea>'
        + '<span class="su-dim" id="tt-out-count">0 / ' + OUT_MAX + '</span> '
        + '<button type="button" class="echip" id="tt-out-save">Save as draft</button></div>'
        + '<div class="su-dim">Nothing is sent until you press Send on a draft.</div>'
        + '<div class="su-dim" id="tt-out-msg" role="status"></div>'
        + '<div id="tt-out-list"></div>'
        + '<h4>Phones that replied STOP</h4><div class="su-dim">Only the texter can opt back in, by replying START.</div>'
        + '<div id="tt-out-stops"></div>';
      fillPicker();
      var ta = q('#tt-out-body'), cnt = q('#tt-out-count');
      ta.oninput = function () { cnt.textContent = String(ta.value || '').length + ' / ' + OUT_MAX; };
      q('#tt-out-save').onclick = async function () {
        var to = String(q('#tt-out-to').value || ''), text = String(ta.value || '');
        if (!to) { say('Register a phone first (step 2), then write the text.'); return; }
        if (!text.trim()) { say('Write the text first.'); return; }
        if (text.length > OUT_MAX) { say('That text is too long: ' + text.length + ' of ' + OUT_MAX + ' characters.'); return; }
        say('Saving…');
        var r = await api('POST', '/api/sms/outbox', { number_id: to, body: text, purpose: 'manual' });
        if (!r.ok) { say(outDraftProblem(r)); return; }      // what was typed stays, to try again
        ta.value = ''; cnt.textContent = '0 / ' + OUT_MAX;
        say('Draft saved. Nothing is sent until you press Send.');
        await refreshList();
      };
      refreshList();
      refreshOptOuts();
    }
    el.hidden = true;
    api('GET', '/api/sms/outbox/status').then(function (r) {
      // 403: not the account owner (or not on the plan) — the section is not theirs. 404: the server
      // predates outbound texts. Both: nothing is shown.
      if (r.status === 403 || r.status === 404) { el.innerHTML = ''; el.hidden = true; return; }
      el.hidden = false;
      if (!r.ok) {
        el.innerHTML = '<h4>Outbound texts</h4><div class="su-dim">' + esc(r.status === 0
          ? 'No answer from the server, so outbound texts could not be checked. Try again.'
          : 'Outbound texts could not be checked just now (error ' + r.status + ').') + '</div>';
        return;
      }
      var s = (r.data && typeof r.data === 'object') ? r.data : {};
      if (s.provisioned === false) {
        el.innerHTML = '<h4>Outbound texts</h4><div class="su-dim">' + esc(OUT_NEEDS_UPDATE) + '</div>';
        return;
      }
      draw(s);
    });
    return { phones: function (list) { phones = Array.isArray(list) ? list : []; if (drawn) fillPicker(); } };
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
