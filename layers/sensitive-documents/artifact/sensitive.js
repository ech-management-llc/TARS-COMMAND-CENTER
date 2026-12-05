/* sensitive.js — the Sensitive Documents screen (W2-34).
 *
 * Opening a sensitive document takes two locks, both on the server:
 *   1. the financials clearance (an uncleared caller never sees the document at all), and
 *   2. a STEP-UP token: POST /api/documents/sensitive/step-up mints one only from a FRESH sign-in
 *      (the server refuses a session token older than about two minutes with 401
 *      reauth_required). The token lasts about five minutes, and the download carries it in
 *      X-Step-Up-Token.
 *
 * So the open flow is: try to mint with the current session; if the server says "re-authenticate",
 * show the password dialog, sign in again through flAuth.signIn (Supabase does the password check;
 * the FL API never sees it), mint, then download. The step-up token is kept IN MEMORY ONLY for its
 * life so several documents can be opened without asking again; it is never stored.
 *
 * "Last opened": the account owner reads it from the activity trail (GET /api/audit?table=documents,
 * DOC_DOWNLOAD rows written by the server on every open). Anyone else, or before the trail's
 * database update, sees only what THIS device recorded for THIS person (FLState's person-keyed
 * browser copy), labelled as such.
 *
 *   flSensitiveDocs.start(document)    wires the page (index.html calls it)
 */
(function () {
  if (window.flSensitiveDocs) return;

  var LAST_KEY = 'fl_sensitive_last_opened_v1';   // this person's device copy (FLState-keyed)
  var STEP_UP_MARGIN_MS = 20000;                  // stop using a token 20 s before it expires
  var TRAIL_PAGES = 4;                            // at most 4 x 500 activity rows per load

  function authed() { return !!(window.flApi && flApi.authed && flApi.authed()); }
  function LD() { return window.flLinkedDocs; }
  function now() { return Date.now(); }

  // ── step-up token, memory only ──
  var stepUp = { token: null, until: 0 };
  function clearStepUp() { stepUp.token = null; stepUp.until = 0; }
  function cachedStepUp() {
    return stepUp.token && now() < stepUp.until ? stepUp.token : null;
  }
  function keepStepUp(data) {
    var ttl = (data && typeof data.expires_in === 'number' && data.expires_in > 0)
      ? data.expires_in * 1000 : 60000;
    stepUp.token = String(data.token);
    stepUp.until = now() + Math.max(ttl - STEP_UP_MARGIN_MS, 5000);
  }

  // The plain words for a step-up mint that did not succeed (not counting 401, which asks again).
  function mintProblem(r) {
    var s = r && r.status;
    if (s === 403) {
      return 'Sensitive documents are limited to cleared principals. Ask the account owner if you '
        + 'need access.';
    }
    if (s === 503) return 'Opening sensitive documents is unavailable for a moment. Try again shortly.';
    if (s === 0) return 'Could not reach Foundation Layer. Check your connection and try again.';
    return 'The document could not be unlocked (error ' + (s || '?') + ').';
  }

  // The plain words for a sign-in that did not go through. The rate limit is tested first:
  // Supabase words it "Request rate limit reached", and "reached" must not read as "reach".
  function signInProblem(m) {
    if (/invalid login|invalid credentials|invalid_grant/i.test(m)) {
      return 'That password didn’t match. Try again.';
    }
    if (/rate.?limit|too many|\b429\b/i.test(m)) {
      return 'Too many tries. Wait a minute, then try again.';
    }
    if (/could not reach|network|failed to fetch/i.test(m)) {
      return 'Could not reach the sign-in service. Check your connection and try again.';
    }
    return 'The sign-in did not go through. Try again.';
  }

  // ── the password dialog ──
  // Resolves { ok: true } after a successful fresh sign-in, or { cancelled: true }.
  var dialogOpen = null;
  function reauthDialog(doc) {
    if (dialogOpen) return dialogOpen;
    var d = doc || document;
    dialogOpen = new Promise(function (resolve) {
      function mk(tag, cls, text) { var e = d.createElement(tag); if (cls) e.className = cls;
                                    if (text != null) e.textContent = text; return e; }
      var ov = mk('div', 'sd-ov');
      ov.id = 'sd-reauth';
      var dlg = mk('div', 'sd-dlg');
      dlg.setAttribute('role', 'dialog');
      dlg.setAttribute('aria-modal', 'true');
      dlg.setAttribute('aria-labelledby', 'sd-reauth-title');
      var h = mk('h2', null, 'Confirm it’s you');
      h.id = 'sd-reauth-title';
      var p = mk('p', null, 'Sensitive documents need a fresh sign-in. Enter your password to '
        + 'open this document. For about five minutes after that, documents open without asking '
        + 'again.');
      var known = window.flAuth && flAuth.email ? (flAuth.email() || '') : '';
      var emailWrap = mk('div', 'sd-field');
      var emailLab = mk('label', 'sd-lab', 'Email');
      emailLab.setAttribute('for', 'sd-reauth-email');
      var email = mk('input', 'sd-in');
      email.id = 'sd-reauth-email';
      email.setAttribute('type', 'email');
      email.setAttribute('autocomplete', 'username');
      email.value = known;
      // the signed-in person confirms THEIR OWN password: the address is fixed when it is known,
      // so this dialog cannot be used to switch to another account
      if (known) email.setAttribute('readonly', '');
      emailWrap.appendChild(emailLab); emailWrap.appendChild(email);
      var pwWrap = mk('div', 'sd-field');
      var pwLab = mk('label', 'sd-lab', 'Password');
      pwLab.setAttribute('for', 'sd-reauth-pw');
      var pw = mk('input', 'sd-in');
      pw.id = 'sd-reauth-pw';
      pw.setAttribute('type', 'password');
      pw.setAttribute('autocomplete', 'current-password');
      pwWrap.appendChild(pwLab); pwWrap.appendChild(pw);
      var err = mk('div', 'sd-msg err');
      err.id = 'sd-reauth-msg';
      err.setAttribute('role', 'alert');
      var bar = mk('div', 'sd-bar');
      var cancel = mk('button', 'sd-up sd-ghost', 'Cancel');
      cancel.setAttribute('type', 'button'); cancel.id = 'sd-reauth-cancel';
      var ok = mk('button', 'sd-up', 'Confirm and open');
      ok.setAttribute('type', 'button'); ok.id = 'sd-reauth-ok';
      bar.appendChild(cancel); bar.appendChild(ok);
      dlg.appendChild(h); dlg.appendChild(p); dlg.appendChild(emailWrap); dlg.appendChild(pwWrap);
      dlg.appendChild(err); dlg.appendChild(bar);
      ov.appendChild(dlg);
      d.body.appendChild(ov);
      var prevFocus = d.activeElement;
      try { (known ? pw : email).focus(); } catch (e) {}

      function close(result) {
        pw.value = '';
        ov.remove();
        dialogOpen = null;
        try { if (prevFocus && prevFocus.focus) prevFocus.focus(); } catch (e) {}
        resolve(result);
      }
      async function submit() {
        var addr = String(email.value || '').trim();
        var secret = String(pw.value || '');
        if (!addr) { err.textContent = 'Enter your email.'; return; }
        if (!secret) { err.textContent = 'Enter your password.'; return; }
        if (!(window.flAuth && flAuth.signIn && (!flAuth.configured || flAuth.configured()))) {
          err.textContent = 'Sign-in is not available on this page. Reload and try again.';
          return;
        }
        ok.disabled = true; cancel.disabled = true; ok.textContent = 'Checking…';
        err.textContent = '';
        var r;
        try { r = await flAuth.signIn(addr, secret); } catch (e) { r = { error: 'network' }; }
        pw.value = '';
        ok.disabled = false; cancel.disabled = false; ok.textContent = 'Confirm and open';
        if (r && !r.error) { close({ ok: true }); return; }
        var m = String((r && r.error) || '');
        err.textContent = signInProblem(m);
        try { pw.focus(); } catch (e) {}
      }
      ok.addEventListener('click', submit);
      cancel.addEventListener('click', function () { close({ cancelled: true }); });
      dlg.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { e.preventDefault && e.preventDefault(); close({ cancelled: true }); }
        else if (e.key === 'Enter') { e.preventDefault && e.preventDefault(); submit(); }
      });
    });
    return dialogOpen;
  }

  // A step-up token: the one in memory, a fresh mint, or (after a 401) the password dialog then a mint.
  // Resolves { ok:true, token } | { ok:false, message } | { ok:false, cancelled:true }.
  async function ensureStepUp(doc, forceReauth) {
    if (!forceReauth) {
      var t = cachedStepUp();
      if (t) return { ok: true, token: t };
      var r = await flDocuments.stepUp();
      if (r && r.ok && r.data && r.data.token) { keepStepUp(r.data); return { ok: true, token: stepUp.token }; }
      if (!(r && r.status === 401)) return { ok: false, message: mintProblem(r) };
    }
    clearStepUp();
    var ans = await reauthDialog(doc);
    if (!ans || !ans.ok) return { ok: false, cancelled: true };
    var r2 = await flDocuments.stepUp();
    if (r2 && r2.ok && r2.data && r2.data.token) {
      keepStepUp(r2.data);
      return { ok: true, token: stepUp.token };
    }
    if (r2 && r2.status === 401) {
      return { ok: false, message: 'Your password was accepted, but the server still asks for a '
        + 'fresher sign-in. Wait a moment and try again.' };
    }
    return { ok: false, message: mintProblem(r2) };
  }

  function downloadProblem(r) {
    var s = r && r.status;
    if (s === 404) return 'This document is no longer available to you.';
    if (s === 502) return 'File storage is not answering right now. Try again shortly.';
    if (s === 0) return 'Could not reach Foundation Layer. Check your connection and try again.';
    return 'The document could not be opened (error ' + (s || '?') + ').';
  }

  // ── last opened ──
  // mode: 'server' | 'device' | 'none'; partial: the trail search stopped before reaching the
  // oldest activity (page cap, or a later page failed), so "no open found" is not "never opened"
  var trail = { mode: 'none', map: {}, partial: false };
  function deviceMap() {
    try {
      var v = window.FLState && FLState.local ? FLState.local(LAST_KEY) : null;
      return v && typeof v === 'object' ? v : {};
    } catch (e) { return {}; }
  }
  function recordDeviceOpen(id) {
    try {
      if (!(window.FLState && FLState.setLocal)) return;
      var m = deviceMap();
      m[String(id)] = new Date(now()).toISOString();
      FLState.setLocal(LAST_KEY, m);
    } catch (e) {}
  }
  function lastOpenedText(doc) {
    var id = String(doc.id);
    if (trail.mode === 'server') {
      var t = trail.map[id];
      if (t) {
        return 'Last opened ' + LD().fmtDateTime(t.at) + (t.by ? ' by ' + t.by : '');
      }
      return trail.partial ? 'Not opened recently (only the latest activity was checked)'
        : 'No opens recorded yet';
    }
    var dev = deviceMap()[id];
    if (dev) return 'You last opened this on this device ' + LD().fmtDateTime(dev);
    return '';
  }

  // Owner: newest DOC_DOWNLOAD per document from the activity trail. Anyone else: device copy.
  // Resolves to the note to show under the list ('' when the trail is in use).
  async function loadTrail(docs, me) {
    trail = { mode: 'device', map: {}, partial: false };
    if (!docs || !docs.length) return '';
    if (!(me && me.role === 'owner')) {
      return 'Who opened each document is visible to the account owner. Below each document you '
        + 'see only when you opened it on this device.';
    }
    var want = {};
    docs.forEach(function (d) { want[String(d.id)] = true; });
    var left = docs.length, before = null, map = {}, more = false, caveat = false;
    for (var page = 0; page < TRAIL_PAGES && left > 0; page++) {
      var r;
      try {
        r = await flApi.callX('GET', '/api/audit?table=documents&limit=500'
                              + (before ? '&before=' + encodeURIComponent(before) : ''));
      } catch (e) { r = { ok: false, status: 0 }; }
      if (!(r && r.ok && r.data && Array.isArray(r.data.events))) {
        if (page === 0) {
          return r && r.status === 503
            ? 'The open history needs a database update that has not been applied yet. Below each '
              + 'document you see only when you opened it on this device.'
            : 'The open history could not be loaded just now. Below each document you see only '
              + 'when you opened it on this device.';
        }
        more = true;   // a later page failed: older activity was not read
        break;
      }
      if (Array.isArray(r.data.not_covered) && r.data.not_covered.length) caveat = true;
      r.data.events.forEach(function (ev) {
        if (!ev || ev.action !== 'DOC_DOWNLOAD') return;
        var id = String(ev.row_id || '');
        if (!want[id] || map[id]) return;
        map[id] = { at: ev.at, by: ev.actor_email || '' };
        left--;
      });
      more = !!(r.data.has_more && r.data.next_before);
      if (!more) break;
      before = r.data.next_before;
    }
    trail = { mode: 'server', map: map, partial: left > 0 && more };
    // the server says on its face what the trail does not hold (rows written before the account
    // was stamped are not served); one plain line of it
    return caveat
      ? 'Open history comes from the activity trail. Opens recorded before your account was set '
        + 'up for it are not included.'
      : '';
  }

  // The shared component this screen needs (an older cached copy of fl-linked-docs.js lacks it).
  function componentReady() {
    var ld = LD();
    return !!(ld && typeof ld.mountCategory === 'function' && Array.isArray(ld.SENSITIVE_KINDS)
              && typeof ld.fmtDateTime === 'function');
  }

  function start(doc) {
    var $ = function (id) { return doc.getElementById(id); };
    var listEl = $('sd-list'), msg = $('sd-msg'), trailNote = $('sd-trail-note');
    if (!componentReady()) {
      listEl.textContent = 'This screen was just updated. Reload the page to finish loading it.';
      return { view: null };
    }
    var me = null, lastDocs = null, view = null;
    var entities = null;

    function emptyWords() {
      return me && (me.role === 'owner' || me.is_genesis)
        ? 'No sensitive documents stored yet.'
        : 'No sensitive documents to show. Only cleared principals can see them; if you expect '
          + 'some here, ask the account owner.';
    }
    // Edit: the owner may correct any document (PATCH lets an owner with edit rights through).
    function mayEdit(d) {
      if (!me) return false;
      if (me.is_genesis || me.role === 'owner') return true;
      return !!(d && d.created_by && me.user_id && String(d.created_by) === String(me.user_id));
    }
    // Delete: the server allows only genesis or the person who uploaded the document.
    function mayDelete(d) {
      if (!me) return false;
      if (me.is_genesis) return true;
      return !!(d && d.created_by && me.user_id && String(d.created_by) === String(me.user_id));
    }
    async function refreshTrail() {
      if (!lastDocs) return;
      var note = await loadTrail(lastDocs, me);
      trailNote.textContent = note;
      if (view) view.rerender();
    }

    async function onOpen(docId) {
      if (!authed()) return { ok: false, message: 'Sign in to open this document.' };
      var su = await ensureStepUp(doc, false);
      if (!su.ok) return su.cancelled ? { ok: false, quiet: true } : su;
      var dl = await flDocuments.downloadUrlSensitive(docId, su.token);
      if (dl && dl.status === 401) {
        // the token lapsed or was refused: one fresh confirmation, then one more try
        clearStepUp();
        su = await ensureStepUp(doc, true);
        if (!su.ok) return su.cancelled ? { ok: false, quiet: true } : su;
        dl = await flDocuments.downloadUrlSensitive(docId, su.token);
      }
      if (dl && dl.ok && dl.data && dl.data.url) {
        recordDeviceOpen(docId);
        if (trail.mode === 'server') {
          trail.map[String(docId)] = { at: new Date(now()).toISOString(),
                                       by: (me && me.email) || '' };
        }
        if (view) view.rerender();
        return { ok: true, url: dl.data.url };
      }
      if (dl && dl.status === 401) {
        clearStepUp();
        return { ok: false, message: 'The unlock expired before the document opened. Try again.' };
      }
      return { ok: false, message: downloadProblem(dl) };
    }

    view = LD().mountCategory(listEl, {
      category: 'sensitive',
      unlocked: true,                  // this tile is where sensitive files are opened
      emptyText: emptyWords(),
      forbiddenText: 'Sensitive documents are limited to cleared principals. Ask the account owner '
        + 'if you need access.',
      groupBy: 'kind',
      kindOrder: LD().SENSITIVE_KINDS,
      onOpen: onOpen,
      canDelete: mayDelete,
      canEdit: mayEdit,
      editKinds: LD().SENSITIVE_KINDS.filter(function (k) { return k !== 'inbound_unclassified'; }),
      entities: function () { return entities; },
      detailText: lastOpenedText,
      onLoaded: function (docs) { lastDocs = docs; refreshTrail(); },
    });

    if (window.flMe && flMe.read && authed()) {
      flMe.read().then(function (r) {
        if (r && r.ok && r.data) {
          me = r.data;
          view.set({ meId: me.user_id, emptyText: emptyWords() });
          refreshTrail();
        }
      }, function () {});
    }

    // company picker
    var sel = $('sd-entity'), note = $('sd-entity-note');
    (async function () {
      if (!authed() || !(window.flEntities && flEntities.listX)) {
        note.textContent = authed() ? '' : 'Sign in to pick one of your companies.';
        return;
      }
      var r;
      try { r = await flEntities.listX(); } catch (e) { r = null; }
      if (r && r.ok && Array.isArray(r.data)) {
        entities = r.data.filter(function (e) { return e && e.code && e.active !== false; })
          .map(function (e) { return { code: String(e.code), name: e.name ? String(e.name) : '' }; });
        entities.forEach(function (e) {
          var o = doc.createElement('option');
          o.setAttribute('value', e.code);
          o.textContent = e.code + (e.name ? ' · ' + e.name : '');
          sel.appendChild(o);
        });
        note.textContent = entities.length ? '' : 'No companies yet. Add one in the Entities tile.';
      } else if (r && r.status === 403) {
        note.textContent = "You don't have access to any companies yet.";
      } else {
        note.textContent = 'Your companies could not be loaded just now. You can still upload '
          + 'without one.';
      }
    })();

    var btn = $('sd-upload');
    btn.addEventListener('click', async function () {
      var input = $('sd-file');
      var f = input.files && input.files[0];
      if (!f) { msg.className = 'sd-msg err'; msg.textContent = 'Choose a file first.'; return; }
      if (!authed()) { msg.className = 'sd-msg err'; msg.textContent = 'Sign in to upload.'; return; }
      var meta = { kind: $('sd-kind').value, notes: 'via Sensitive Documents' };
      if (sel.value) meta.entity_code = sel.value;
      btn.disabled = true; msg.className = 'sd-msg'; msg.textContent = 'Uploading securely…';
      try {
        var up = await flDocuments.upload(f, meta);
        if (up && up.ok && up.data && up.data.id) {
          msg.className = 'sd-msg ok'; msg.textContent = 'Uploaded to the secure store.';
          input.value = '';
          view.reload();
        } else if (up && up.status === 403) {
          msg.className = 'sd-msg err';
          msg.textContent = 'Sensitive documents are limited to cleared principals. Ask the '
            + 'account owner.';
        } else if (up && up.status === 413) {
          msg.className = 'sd-msg err';
          msg.textContent = 'That file is too large. The limit is 25 MB.';
        } else {
          msg.className = 'sd-msg err';
          msg.textContent = 'Upload failed (error ' + ((up && up.status) || '?') + ').';
        }
      } catch (e) {
        msg.className = 'sd-msg err'; msg.textContent = 'Upload failed.';
      } finally {
        btn.disabled = false;
      }
    });
    return { view: view };
  }

  window.flSensitiveDocs = {
    start: start,
    _ensureStepUp: ensureStepUp,
    _clearStepUp: clearStepUp,
    _signInProblem: signInProblem,
  };
})();
