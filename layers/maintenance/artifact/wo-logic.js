/* ════════════════════════════════════════════════════════════════
   wo-logic.js — the Maintenance screen's rules, kept free of the page so node can test them (W2-23).

   Nothing here touches the DOM or the network. maintenance.js (the page) calls these:

     WOLogic.flags(w, knobs, now)      what is wrong with one job today: open too long, past the
                                       emergency window, past its due date, over the approval line
     WOLogic.kpis(list, knobs, now)    the counts across the top of the screen
     WOLogic.buildCreate(form)         the POST body for a new job
     WOLogic.buildPatch(orig, form)    the PATCH body for an edit: ONLY what changed is sent
     WOLogic.buildBill(w, form)        the POST /api/payables body for a finished job's bill
     WOLogic.docsView(res)             how to show the job's linked documents (TD-195 rule)
     WOLogic.errText(res, verb)        the server's own words for a refusal, in plain English

   NULL-vs-0 honesty (the rule the create form already followed): a blank box is "not known", so
   on create it is left out, and a typed 0 is a real zero and is kept. On an edit, a box that was
   blank and is still blank is left out; a box that HAD a value and is now blank sends null, which
   is how a person clears a field. A box whose value did not change is never sent, so saving a
   notes-only edit can never unlink a vendor, a property or a project.

   The tile-settings knobs (data/STUB_TILE_SETTINGS.json 'maintenance', saved per owner through
   shared/fl-tile-settings.js): escalate_days, emergency_sla_hours, approval_threshold. A missing
   or unusable knob falls back to the file's default, never to zero.
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  var DEFAULT_KNOBS = { escalate_days: 7, emergency_sla_hours: 24, approval_threshold: 1000 };
  var DAY = 86400000, HOUR = 3600000;

  // The real escaper: all five characters (TD-239).
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function blank(v) { return v == null || String(v).trim() === ''; }
  function clean(v) { return blank(v) ? null : String(v).trim(); }

  // The job's one-line description. The board writes details.summary; the API's own harness writes
  // details.issue — read either, so a job made either way shows its words.
  function summaryOf(w) {
    var d = (w && w.details) || {};
    if (!blank(d.summary)) return String(d.summary);
    if (!blank(d.issue)) return String(d.issue);
    return '';
  }

  // "$1,250.50" / "1250" / "0" -> number; blank -> undefined (unknown); anything else -> NaN (refuse).
  function parseMoney(v) {
    if (blank(v)) return undefined;
    var s = String(v).replace(/[$,\s]/g, '');
    if (!/^-?\d*\.?\d+$/.test(s)) return NaN;
    return parseFloat(s);
  }

  function knobsOf(k) {
    var out = {};
    Object.keys(DEFAULT_KNOBS).forEach(function (key) {
      var n = k && k[key] != null && k[key] !== '' ? Number(k[key]) : NaN;
      out[key] = isFinite(n) && n >= 0 ? n : DEFAULT_KNOBS[key];
    });
    return out;
  }

  // 'YYYY-MM-DD' for a Date, in the browser's own day (the day the person is living in).
  function ymd(d) {
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
  }
  function dateOnly(v) { return blank(v) ? null : String(v).slice(0, 10); }
  function localMidnight(s) {
    var p = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    return p ? new Date(+p[1], +p[2] - 1, +p[3]) : null;
  }

  // When the clock on a job started: the day it was opened (a person can back-date it), else the
  // moment the record was made. A job with neither has no age, and is never called overdue.
  function startOf(w) {
    var created = w && w.created_at ? new Date(w.created_at) : null;
    if (created && isNaN(created.getTime())) created = null;
    var opened = w && w.opened ? localMidnight(dateOnly(w.opened)) : null;
    if (opened && created && ymd(created) === dateOnly(w.opened)) return created;   // same day: the exact time
    return opened || created;
  }

  function isOpen(w) { return !!w && w.status !== 'done'; }

  // What is wrong with one job today. A finished job carries no flags.
  function flags(w, knobs, now) {
    var k = knobsOf(knobs), t = now instanceof Date ? now : new Date(now == null ? Date.now() : now);
    var out = { open: isOpen(w), ageDays: null, ageHours: null, escalated: false, slaBreached: false,
                pastDue: false, needsOk: false, red: false, reasons: [] };
    if (!out.open) return out;
    var start = startOf(w);
    if (start) {
      var ms = t.getTime() - start.getTime();
      out.ageHours = Math.max(0, Math.floor(ms / HOUR));
      out.ageDays = Math.max(0, Math.floor(ms / DAY));
      if (out.ageDays > k.escalate_days) {
        out.escalated = true;
        out.reasons.push('Open ' + out.ageDays + ' days (your limit is ' + k.escalate_days + ')');
      }
      if (w.priority === 'urgent' && ms > k.emergency_sla_hours * HOUR) {
        out.slaBreached = true;
        out.reasons.push('Past the ' + k.emergency_sla_hours + '-hour emergency window');
      }
    }
    var due = dateOnly(w.due);
    if (due && due < ymd(t)) {
      out.pastDue = true;
      out.reasons.push('Past its due date (' + due + ')');
    }
    var cost = w.est_cost == null || w.est_cost === '' ? null : Number(w.est_cost);
    if (cost != null && isFinite(cost) && cost > k.approval_threshold) {
      out.needsOk = true;
      out.reasons.push('Over your $' + k.approval_threshold.toLocaleString('en-US') + ' approval line');
    }
    out.red = out.escalated || out.slaBreached || out.pastDue;
    return out;
  }

  function kpis(list, knobs, now) {
    var r = { open: 0, urgent: 0, late: 0, needsOk: 0, awaiting: 0, done: 0 };
    (list || []).forEach(function (w) {
      if (!w) return;
      if (w.status === 'done') { r.done++; return; }
      r.open++;
      if (w.priority === 'urgent') r.urgent++;
      if (w.status === 'awaiting_vendor') r.awaiting++;
      var f = flags(w, knobs, now);
      if (f.red) r.late++;
      if (f.needsOk) r.needsOk++;
    });
    return r;
  }

  // ── writes ──────────────────────────────────────────────────────────────────────────────────
  // The top-level columns the screen edits, and how each box is read.
  var TEXT_FIELDS = ['property_id', 'entity_code', 'priority', 'vendor_id', 'assigned_to',
                     'reno_project_id', 'notes'];
  var DATE_FIELDS = ['due', 'opened'];

  function buildCreate(form) {
    form = form || {};
    var errors = [], p = {};
    var summary = clean(form.summary);
    if (!summary) errors.push('A summary is required.');
    p.status = clean(form.status) || 'open';
    TEXT_FIELDS.concat(DATE_FIELDS).forEach(function (f) {
      var v = clean(form[f]);
      if (v != null) p[f] = v;                                   // blank -> omitted -> unknown
    });
    var cost = parseMoney(form.est_cost);
    if (cost !== undefined) {
      if (isNaN(cost) || cost < 0) errors.push('Est. cost must be a plain amount like 450 or 1250.50 (0 means no charge).');
      else p.est_cost = cost;                                    // keeps a typed 0
    }
    var details = { source: 'manual' };
    if (summary) details.summary = summary;
    var rep = clean(form.reported_by);
    if (rep) details.reported_by = rep;
    p.details = details;
    return { payload: p, errors: errors };
  }

  function sameValue(a, b) {
    if (a == null && b == null) return true;
    if (a == null || b == null) return false;
    return String(a) === String(b);
  }

  function buildPatch(orig, form) {
    orig = orig || {}; form = form || {};
    var errors = [], patch = {};
    var summary = clean(form.summary);
    if (!summary) errors.push('A summary is required.');

    var status = clean(form.status);
    if (status && !sameValue(status, orig.status)) patch.status = status;   // never cleared

    TEXT_FIELDS.forEach(function (f) {
      if (!(f in form)) return;                                   // a box the form does not carry
      var v = clean(form[f]), was = blank(orig[f]) ? null : String(orig[f]);
      if (!sameValue(v, was)) patch[f] = v;                       // null = cleared on purpose
    });
    DATE_FIELDS.forEach(function (f) {
      if (!(f in form)) return;
      var v = dateOnly(clean(form[f])), was = dateOnly(orig[f]);
      if (!sameValue(v, was)) patch[f] = v;
    });
    if ('est_cost' in form) {
      var cost = parseMoney(form.est_cost);
      var wasCost = orig.est_cost == null || orig.est_cost === '' ? null : Number(orig.est_cost);
      if (cost !== undefined && (isNaN(cost) || cost < 0)) {
        errors.push('Est. cost must be a plain amount like 450 or 1250.50 (0 means no charge).');
      } else {
        var nowCost = cost === undefined ? null : cost;
        if (!(nowCost === wasCost || (nowCost != null && wasCost != null && Math.abs(nowCost - wasCost) < 0.005))) {
          patch.est_cost = nowCost;
        }
      }
    }

    // details is one JSON column: send the WHOLE object back with only the edited keys changed, so
    // keys this screen does not show (photos, source, issue, anything newer) survive the edit.
    var was = (orig.details && typeof orig.details === 'object') ? orig.details : {};
    var d = {};
    Object.keys(was).forEach(function (key) { d[key] = was[key]; });
    if (summary && summary !== summaryOf(orig)) d.summary = summary;
    if ('reported_by' in form) {
      var rep = clean(form.reported_by);
      if (rep == null) delete d.reported_by; else d.reported_by = rep;
    }
    if (JSON.stringify(d) !== JSON.stringify(was)) patch.details = d;
    return { patch: patch, errors: errors };
  }

  // The details object to send, re-based on the job as the server holds it NOW (RB-1). `orig` is the
  // copy the drawer was drawn from, `sent` what buildPatch made of it, `fresh` the job's details just
  // read back. Only the keys this edit changed are taken from `sent`; every other key (the server's
  // send history, its counter and its unclear marks among them) comes from `fresh`, so a Save never
  // writes back an old copy of what the server recorded since the drawer opened.
  function rebaseDetails(orig, sent, fresh) {
    var o = (orig && typeof orig === 'object') ? orig : {};
    var s = (sent && typeof sent === 'object') ? sent : {};
    var f = (fresh && typeof fresh === 'object' && !Array.isArray(fresh)) ? fresh : {};
    var out = {};
    Object.keys(f).forEach(function (k) { out[k] = f[k]; });
    var keys = {};
    Object.keys(o).forEach(function (k) { keys[k] = 1; });
    Object.keys(s).forEach(function (k) { keys[k] = 1; });
    Object.keys(keys).forEach(function (k) {
      var inS = Object.prototype.hasOwnProperty.call(s, k), inO = Object.prototype.hasOwnProperty.call(o, k);
      if (inS === inO && JSON.stringify(s[k]) === JSON.stringify(o[k])) return;   // not this edit's key
      if (inS) out[k] = s[k]; else delete out[k];
    });
    return out;
  }

  // A finished job's bill. The bill is a record of money owed; nothing is paid from here.
  function billDraft(w) {
    w = w || {};
    return { item: summaryOf(w), amount: w.est_cost == null ? '' : String(w.est_cost), due_date: '' };
  }

  function buildBill(w, form) {
    w = w || {}; form = form || {};
    var errors = [], p = { status: 'unpaid' };
    var item = clean(form.item);
    if (!item) errors.push('Say what the bill is for.');
    else p.item = item;
    var amt = parseMoney(form.amount);
    if (amt !== undefined) {
      if (isNaN(amt) || amt < 0) errors.push('The amount must be a plain amount like 450 or 1250.50.');
      else p.amount = amt;
    }
    var due = dateOnly(clean(form.due_date));
    if (due) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) errors.push('The due date must be a date.');
      else p.due_date = due;
    }
    if (w.id) p.work_order_id = String(w.id);
    ['vendor_id', 'property_id', 'entity_code'].forEach(function (f) { if (!blank(w[f])) p[f] = String(w[f]); });
    p.details = { source: 'maintenance' };
    return { payload: p, errors: errors };
  }

  // ── reads ───────────────────────────────────────────────────────────────────────────────────
  // GET /api/documents?target=work_order:<id>. The API answers 404 when the caller can read the job
  // only through its property: the documents on a job are shown to the people who own the job or
  // were given its company, not to everyone who can see the property (TD-195; the owner's answer is
  // assumed "no", the current server behaviour). That is a rule, not a failure, so it gets its own
  // plain sentence instead of an error. Only a job that HAS a property can be seen that way: a 404
  // for a job with no property (deleted since the list loaded, or its company grant removed) is
  // 'gone', never the property sentence.
  function docsView(res, w) {
    if (res && res.ok && Array.isArray(res.data)) {
      return { state: res.data.length ? 'list' : 'empty', docs: res.data };
    }
    if (res && res.status === 404) {
      return { state: w && !blank(w.property_id) ? 'hidden_via_property' : 'gone', docs: [] };
    }
    if (res && res.status === 401) return { state: 'signed_out', docs: [] };
    return { state: 'error', docs: [] };
  }

  // ctx.viaProperty: the job is still on screen and has a property. The server answers 404 to a
  // change from someone who sees the job only through its property (the strict row-edit rule), so
  // that refusal is explained instead of being called "not found" while the job is still listed.
  function errText(res, verb, ctx) {
    verb = verb || 'saved';
    if (res && res.status === 404 && ctx && ctx.viaProperty) {
      return 'You can see this job through its property, but only the person who entered it or people ' +
        'given its company can change it. Nothing was ' + verb + '.';
    }
    var d = res && res.data, detail = '';
    if (d && typeof d.detail === 'string') detail = d.detail;
    else if (d && Array.isArray(d.detail)) {
      detail = d.detail.map(function (x) { return x && x.msg ? String(x.msg).replace(/^Value error, /, '') : ''; })
        .filter(Boolean).join('; ');
    }
    var st = res ? res.status : 0;
    if (st === 0) return 'The service did not answer, so nothing was ' + verb + '. Try again in a moment.';
    if (st === 401) return 'Your session expired, so nothing was ' + verb + '. Sign in again, then retry.';
    if (st === 403) return 'Your account can see this but not change it' + (detail ? ' (' + detail + ')' : '') + '. Nothing was ' + verb + '.';
    if (st === 404) return (detail ? 'Not found: ' + detail : 'That record is not in your reach any more') + '. Nothing was ' + verb + '.';
    if (st === 503) return (detail || 'This feature needs a database update that has not been applied yet') + ' Nothing was ' + verb + '.';
    return (detail ? detail : 'The server refused it (code ' + st + ')') + '. Nothing was ' + verb + '.';
  }

  // The vendor's name for a job: the linked vendor record, else the old free-text name.
  // vendors == null means the vendor list did not load (not a permission answer about this vendor).
  function vendorName(w, vendors) {
    if (!w) return '';
    if (!blank(w.vendor_id)) {
      var v = findById(vendors, w.vendor_id);
      if (v) return v.label || '(unnamed vendor)';
      if (!blank(w.assigned_to)) return String(w.assigned_to);
      return vendors == null ? 'A vendor (the vendor list could not be loaded)' : 'A vendor record you cannot see';
    }
    return blank(w.assigned_to) ? '' : String(w.assigned_to);
  }

  // The vendor's paperwork as recorded in Vendors & Professionals (details.w9 / details.coi).
  // Vendors saved by the setup wizard before CT1 carry w9_on_file 'Yes' / 'No' instead: read in the tile's words.
  var OLD_W9 = { Yes: 'On file', No: 'Missing' };
  function vendorPapers(v) {
    if (!v) return '';
    var d = v.details || {};
    var w9raw = !blank(d.w9) ? d.w9 : (OLD_W9[d.w9_on_file] || d.w9_on_file);
    var w9 = blank(w9raw) ? 'not recorded' : String(w9raw);
    var coi = blank(d.coi) ? 'not recorded' : String(d.coi);
    return 'W-9: ' + w9 + ' · Insurance (COI): ' + coi;
  }

  function findById(list, id) {
    if (!list || id == null) return null;
    for (var i = 0; i < list.length; i++) if (list[i] && String(list[i].id) === String(id)) return list[i];
    return null;
  }

  var api = {
    DEFAULT_KNOBS: DEFAULT_KNOBS, esc: esc, summaryOf: summaryOf, parseMoney: parseMoney,
    knobsOf: knobsOf, ymd: ymd, startOf: startOf, isOpen: isOpen, flags: flags, kpis: kpis,
    buildCreate: buildCreate, buildPatch: buildPatch, rebaseDetails: rebaseDetails, billDraft: billDraft, buildBill: buildBill,
    docsView: docsView, errText: errText, vendorName: vendorName, vendorPapers: vendorPapers,
    findById: findById
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && !root.WOLogic) root.WOLogic = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
