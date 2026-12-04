/* ════════════════════════════════════════════════════════════════
   fl-api-legal.js — the Legal and Sign tiles' seam to the FL API (W2-26).

   Loaded AFTER shared/fl-api.js. Every call goes through flApi.callX (the one authed-fetch path:
   token, refresh, one retry on a 401), so nothing here holds or sends a token itself. Every method
   is STATUS-CARRYING and never throws: it resolves to { ok, status, data }, status 0 meaning no
   session or no answer — so a screen can tell "not allowed" (403) from "not found" (404) from
   "the server is down" and say which, in plain words.

     flLegalMatters  /api/legal-matters        list / get / create / update / delete
     flLegalLeases   /api/leases?status=active  the active-lease count for the Legal KPI row
     flSignedDocs    /api/documents             executed (signed) documents, their links, open
     flLegal         pure helpers both screens use (escaping, plain refusal text, KPIs, the
                     form-to-request shaping) — no network, tested in tests/w2_26_legal_sign.test.js

   SIGN, BY RULING (owner, 2026-08-27, ruling 2): sending for signature happens OUTSIDE Foundation
   Layer (DocuSign); FL keeps only the executed, signed copy. Nothing here sends, starts, reminds or
   reads an envelope, and nothing reports an envelope status FL cannot know.
   ════════════════════════════════════════════════════════════════ */
(function () {
  if (window.flLegal) return;

  var NONE = { ok: false, status: 0, data: null };
  function callX(method, path, body) {
    var api = window.flApi;
    if (!api || typeof api.callX !== 'function') return Promise.resolve(NONE);
    try {
      return Promise.resolve(api.callX(method, path, body)).then(function (r) { return r || NONE; },
        function () { return NONE; });
    } catch (e) { return Promise.resolve(NONE); }
  }
  function enc(x) { return encodeURIComponent(String(x == null ? '' : x)); }

  // ── vocabularies (mirror src/models/legal_matter.py; the server re-validates: 422) ──
  var KINDS = ['eviction', 'dispute', 'contract', 'insurance_claim', 'compliance', 'other'];
  var KIND_LABELS = { eviction: 'Eviction', dispute: 'Dispute', contract: 'Contract or closing',
    insurance_claim: 'Insurance claim', compliance: 'Compliance', other: 'Other' };
  var STATUSES = ['open', 'pending', 'closed'];
  var STATUS_LABELS = { open: 'Open', pending: 'Pending', closed: 'Closed' };
  // The fields the add/edit form carries, in the order the API model declares them.
  var FIELDS = ['title', 'kind', 'status', 'counterparty', 'opened_date', 'next_action',
    'next_action_date', 'entity_code', 'property_id', 'notes'];

  window.flLegalMatters = {
    listX: function (filters) {
      filters = filters || {};
      var q = [];
      if (filters.status) q.push('status=' + enc(filters.status));
      if (filters.property_id) q.push('property_id=' + enc(filters.property_id));
      return callX('GET', '/api/legal-matters' + (q.length ? '?' + q.join('&') : ''));
    },
    getX: function (id) { return callX('GET', '/api/legal-matters/' + enc(id)); },
    createX: function (body) { return callX('POST', '/api/legal-matters', body); },
    updateX: function (id, patch) { return callX('PATCH', '/api/legal-matters/' + enc(id), patch); },
    delX: function (id) { return callX('DELETE', '/api/legal-matters/' + enc(id)); },
  };

  // Active leases, for the Legal KPI row. count is a number only when the server answered with a
  // list; anything else is passed on as it is (the screen shows "—", never a made-up number).
  window.flLegalLeases = {
    activeX: function () {
      return callX('GET', '/api/leases?status=active').then(function (r) {
        if (r.ok && Array.isArray(r.data)) return { ok: true, status: r.status, count: r.data.length };
        return { ok: false, status: r.ok ? 0 : r.status, count: null };
      });
    },
  };

  // ── signed documents (Sign tile) ──────────────────────────────────────────────────────────
  // The Sign tile's drop files into the folder 'Signed documents', which shared/docdrop.js stores
  // as kind 'signed_documents'. The other kinds are the names that, by themselves, mean an
  // executed copy (a signed lease, a signed notice, a signed closing package) for files filed from
  // elsewhere. A kind that could also hold an unsigned draft ('leases', 'contracts_closings') is
  // deliberately NOT here: this list must only ever show documents that are signed.
  var SIGNED_FOLDER = 'Signed documents';
  var SIGNED_KINDS = ['signed_documents', 'signed_lease', 'signed_notice', 'signed_closing'];
  var SIGNED_LABELS = { signed_documents: 'Signed document', signed_lease: 'Signed lease',
    signed_notice: 'Signed notice', signed_closing: 'Signed closing package' };
  var DOCUSIGN_URL = 'https://app.docusign.com/';

  // Merge the per-kind answers into one list, newest first, each document once. ok when at least
  // one kind answered; partial when some did and some did not (the screen says the list may be
  // short); status is the first failure's status when nothing answered.
  function mergeSigned(results) {
    var seen = {}, docs = [], okN = 0, firstBad = null;
    (results || []).forEach(function (r) {
      if (r && r.ok && Array.isArray(r.data)) {
        okN++;
        r.data.forEach(function (d) {
          if (!d || d.id == null || seen[d.id]) return;
          seen[d.id] = true;
          docs.push(d);
        });
      } else if (!firstBad) {
        firstBad = r || NONE;
      }
    });
    docs.sort(function (a, b) {
      var x = String(a.uploaded_at || ''), y = String(b.uploaded_at || '');
      return x < y ? 1 : x > y ? -1 : 0;
    });
    return { ok: okN > 0, partial: okN > 0 && !!firstBad, status: okN > 0 ? 200 : (firstBad ? firstBad.status : 0),
      docs: docs };
  }

  window.flSignedDocs = {
    kinds: SIGNED_KINDS.slice(),
    folder: SIGNED_FOLDER,
    listX: function () {
      return Promise.all(SIGNED_KINDS.map(function (k) {
        return callX('GET', '/api/documents?kind=' + enc(k));
      })).then(mergeSigned);
    },
    linksX: function (id) { return callX('GET', '/api/documents/' + enc(id) + '/links'); },
    openX: function (id) { return callX('GET', '/api/documents/' + enc(id) + '/download'); },
  };

  // ── pure helpers ──────────────────────────────────────────────────────────────────────────
  // The real escaper: all five characters, for text and for attribute values.
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // A FastAPI 422 body -> one readable line ("title: String should have at least 1 character").
  function detail422(data) {
    var d = data && data.detail;
    if (typeof d === 'string') return d;
    if (Array.isArray(d)) {
      return d.map(function (x) {
        var locs = Array.isArray(x && x.loc) ? x.loc : [];
        var loc = locs.filter(function (l) { return typeof l === 'string' && l !== 'body'; }).slice(-1)[0];
        return (loc ? loc.replace(/_/g, ' ') + ': ' : '') + String((x && x.msg) || '').replace(/^Value error, /, '');
      }).filter(Boolean).join(' · ');
    }
    return '';
  }
  // A phrase ends as a sentence (the server's words come without a full stop).
  function sentence(s) {
    s = String(s || '').trim();
    return !s ? '' : /[.!?]$/.test(s) ? s : s + '.';
  }
  function serverWords(data) {
    var d = data && data.detail;
    if (typeof d === 'string') return sentence(d);
    if (d && typeof d === 'object' && typeof d.message === 'string') return sentence(d.message);
    return '';
  }

  // One plain sentence for a refused or failed request. `what` is what was being done
  // ('save', 'delete', 'load'); a write that failed always says nothing was changed.
  function refusalText(status, data, what) {
    var write = what === 'save' || what === 'delete';
    var nothing = write ? ' Nothing was changed.' : '';
    var words = serverWords(data);
    if (status === 0) {
      return 'No answer came back from the server. It may be your connection or a problem on our side; try again in a moment.' + nothing;
    }
    if (status === 401) return 'Your session has ended. Sign in again, then try once more.' + nothing;
    if (status === 403) {
      return 'Not allowed: ' + (words || 'your access to this company is view-only.') + nothing;
    }
    if (status === 404) {
      return 'Not found: ' + (words || 'that item is not in your reach (it may have been removed).') +
        (write ? ' Reload the list and try again.' + nothing : '');
    }
    if (status === 409) return 'That conflicts with what is already saved: ' + (words || 'reload and try again.') + nothing;
    if (status === 422) return 'Please check the fields: ' + sentence(detail422(data) || 'a value was not accepted') + nothing;
    if (status === 503) {
      return 'This part of the service is not ready yet (a database update has not been applied, or the database is busy). Try again later.' + nothing;
    }
    return 'The server answered with an error (' + status + ').' + nothing;
  }

  function isoToday(now) {
    var d = now ? new Date(now) : new Date();
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
  }

  // The Legal KPI row, from the rows the server returned (never a made-up number). activeLeases
  // is the count from flLegalLeases, or null when it could not be read (shown as "—").
  function kpis(matters, activeLeases, today) {
    var list = Array.isArray(matters) ? matters : [];
    var t = today || isoToday();
    var out = { total: list.length, open: 0, pending: 0, closed: 0, contracts: 0, overdue: 0, next: null,
      activeLeases: (typeof activeLeases === 'number' && isFinite(activeLeases)) ? activeLeases : null };
    list.forEach(function (m) {
      var st = m && m.status;
      if (st === 'open') out.open++;
      else if (st === 'pending') out.pending++;
      else if (st === 'closed') out.closed++;
      if (st === 'closed') return;
      if (m.kind === 'contract') out.contracts++;
      var due = m.next_action_date ? String(m.next_action_date).slice(0, 10) : '';
      if (!due) return;
      if (due < t) out.overdue++;
      if (!out.next || due < out.next.date) {
        out.next = { date: due, title: m.title || '', action: m.next_action || '', id: m.id };
      }
    });
    return out;
  }

  // A pill for a next-action date: overdue, due within a week, or later.
  function dueTag(date, today) {
    if (!date) return null;
    var d = String(date).slice(0, 10), t = today || isoToday();
    if (d < t) return { cls: 'rr', txt: 'overdue · ' + d };
    var days = Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(t + 'T00:00:00Z')) / 86400000);
    if (days <= 7) return { cls: 'ry', txt: (days === 0 ? 'today' : 'in ' + days + ' day' + (days === 1 ? '' : 's')) + ' · ' + d };
    return { cls: '', txt: d };
  }

  // Form values -> the create body. Blank text is left out (an unknown stays unknown, never "");
  // the title is required; kind/status must be in the vocabulary. -> {body} or {error}.
  function matterBody(values) {
    values = values || {};
    var body = {};
    FIELDS.forEach(function (f) {
      var v = values[f];
      if (v == null) return;
      v = String(v).trim();
      if (v !== '') body[f] = v;
    });
    if (!body.title) return { error: 'A title is required.' };
    if (body.kind && KINDS.indexOf(body.kind) < 0) return { error: 'Pick a type from the list.' };
    if (body.status && STATUSES.indexOf(body.status) < 0) return { error: 'Pick a status from the list.' };
    var dateRe = /^\d{4}-\d{2}-\d{2}$/;
    if (body.opened_date && !dateRe.test(body.opened_date)) return { error: 'The opened date must be a date.' };
    if (body.next_action_date && !dateRe.test(body.next_action_date)) return { error: 'The next-action date must be a date.' };
    return { body: body };
  }

  // The PATCH for an edit: only the fields that changed. A field the person emptied is sent as
  // null (cleared); a field left as it was is not sent at all, so an unchanged company or property
  // never trips the move guards. -> {patch} (possibly empty) or {error}.
  function matterPatch(existing, values) {
    var shaped = matterBody(values);
    if (shaped.error) return shaped;
    var body = shaped.body, old = existing || {}, patch = {};
    FIELDS.forEach(function (f) {
      var before = old[f] == null ? '' : String(old[f]);
      if (f === 'opened_date' || f === 'next_action_date') before = before.slice(0, 10);
      var after = body[f] == null ? '' : body[f];
      if (before === after) return;
      if (after === '' && f === 'status') return;        // status cannot be cleared
      patch[f] = after === '' ? null : after;
    });
    return { patch: patch };
  }

  // A document link -> what to call it and which tile shows it. `ctx.properties` maps a property id
  // to its row (address) when the caller has the list; otherwise the label stays generic.
  function linkLabel(link, ctx) {
    var t = link && link.target_type, id = link && link.target_id;
    var props = (ctx && ctx.properties) || {};
    if (t === 'property') {
      var p = props[id];
      return { text: p && p.address ? 'Property: ' + p.address : 'A property', tile: 'property-file' };
    }
    if (t === 'lease') return { text: 'A lease', tile: 'rent-roll' };
    if (t === 'entity') return { text: 'Company: ' + (id || ''), tile: 'entities' };
    if (t === 'deal') return { text: 'A deal', tile: 'deal-analyzer' };
    if (t === 'work_order') return { text: 'A work order', tile: 'maintenance' };
    if (t === 'admin_record') return { text: 'A record', tile: null };
    return { text: 'A linked record', tile: null };
  }

  // Only an https address is ever opened (the short-lived signed link the API mints).
  function isSafeHttpsUrl(u) {
    try { return new URL(String(u)).protocol === 'https:'; } catch (e) { return false; }
  }

  window.flLegal = {
    KINDS: KINDS, KIND_LABELS: KIND_LABELS, STATUSES: STATUSES, STATUS_LABELS: STATUS_LABELS,
    FIELDS: FIELDS, SIGNED_KINDS: SIGNED_KINDS, SIGNED_LABELS: SIGNED_LABELS, SIGNED_FOLDER: SIGNED_FOLDER,
    DOCUSIGN_URL: DOCUSIGN_URL,
    esc: esc, detail422: detail422, refusalText: refusalText, isoToday: isoToday, kpis: kpis,
    dueTag: dueTag, matterBody: matterBody, matterPatch: matterPatch, mergeSigned: mergeSigned,
    linkLabel: linkLabel, isSafeHttpsUrl: isSafeHttpsUrl,
    kindLabel: function (k) { return KIND_LABELS[k] || (k ? String(k) : '—'); },
    statusLabel: function (s) { return STATUS_LABELS[s] || (s ? String(s) : '—'); },
    signedLabel: function (k) { return SIGNED_LABELS[k] || 'Signed document'; },
  };
})();
