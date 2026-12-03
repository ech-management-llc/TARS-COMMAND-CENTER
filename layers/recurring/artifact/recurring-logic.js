/* layers/recurring/artifact/recurring-logic.js — the Recurring screen's logic that needs no browser
   (W2-15). Loaded by index.html as a plain script (window.FLRecurringLogic) and by
   tests/w2_15_recurring.test.js through require().

   THE WEEKDAY CONVENTION — 0 = Monday … 6 = Sunday. It is the server's (Python date.weekday(),
   src/services/recurring_deadline.py WEEKDAYS), NOT JavaScript's getDay() (0 = Sunday). The weekly
   "day" the screen sends is always an index into WEEKDAYS below, so the item lands on the same day in
   the list, on the calendar projection, and in the database.

   Nothing here touches the network or the page; every value that reaches HTML goes through esc(). */
(function (root) {
  'use strict';

  var WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  // The server maps these onto its calendar types (recurring_deadline._TYPE_MAP / TYPE_CHOICES).
  var TYPES = ['payment', 'task', 'filing', 'tax', 'loan', 'other'];
  var TYPE_LABELS = { payment: 'Payment', task: 'Task', filing: 'Filing', tax: 'Tax', loan: 'Loan',
                      other: 'Other' };
  var CADENCES = ['weekly', 'monthly', 'quarterly', 'annual'];
  var CADENCE_LABELS = { weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Every 3 months',
                         annual: 'Yearly' };
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DAY_CLAMP = 28;
  var ANCHOR_KEY = 'anchor_date';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function isInt(v) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v; }

  function ordinal(n) {
    var s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }

  // "YYYY-MM-DD" -> {y, m, d} or null. No Date object, so no time-zone shift.
  function parseIso(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso == null ? '' : iso).trim());
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1) return null;
    var dim = [31, (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31,
               31, 30, 31, 30, 31][mo - 1];
    if (d > dim) return null;
    return { y: y, m: mo, d: d };
  }

  function fmtDate(iso) {
    var p = parseIso(iso);
    return p ? (MONTHS[p.m - 1] + ' ' + p.d + ', ' + p.y) : '';
  }

  function weekdayName(day) {
    return (isInt(day) && day >= 0 && day <= 6) ? WEEKDAYS[day] : null;
  }

  function details(r) { return (r && r.details && typeof r.details === 'object') ? r.details : {}; }
  function anchorOf(r) { var a = details(r)[ANCHOR_KEY]; return parseIso(a) ? String(a).trim() : ''; }

  // Plain-English "how often": "Every Monday", "Monthly on the 5th", "Yearly on the 15th".
  function cadenceLabel(r) {
    if (!r || !r.cadence) return 'No schedule';
    var day = r.day;
    if (r.cadence === 'weekly') {
      var wd = weekdayName(day);
      return wd ? ('Every ' + wd) : 'Weekly';
    }
    var base = CADENCE_LABELS[r.cadence] || String(r.cadence);
    if (isInt(day) && day >= 1) return base + ' on the ' + ordinal(Math.min(day, DAY_CLAMP));
    return base;
  }

  // Choices for the day select: the seven weekdays (values 0..6) for weekly, days 1..28 otherwise.
  function dayOptions(cadence) {
    var out = [];
    if (cadence === 'weekly') {
      for (var i = 0; i < 7; i++) out.push({ value: String(i), label: WEEKDAYS[i] });
      return out;
    }
    for (var d = 1; d <= DAY_CLAMP; d++) out.push({ value: String(d), label: 'the ' + ordinal(d) });
    return out;
  }

  function dayHint(cadence) {
    if (cadence === 'weekly') return 'Pick the weekday it happens on.';
    if (cadence === 'monthly') return 'Days 29 to 31 are not offered so short months never skip a payment.';
    if (cadence === 'quarterly') return 'Every three months, counted from the start date if you give one, otherwise in January, April, July and October.';
    if (cadence === 'annual') return 'Once a year, in the month of the start date. Without a start date it uses the month the item was added.';
    return 'Pick how often it repeats first.';
  }

  // The day value to show selected for an existing item (a stored day above 28 shows as the 28th,
  // which is the date the server already uses for it).
  function daySelectValue(cadence, day) {
    if (!isInt(day)) return '';
    if (cadence === 'weekly') return (day >= 0 && day <= 6) ? String(day) : '';
    if (day < 1) return '';
    return String(Math.min(day, DAY_CLAMP));
  }

  // The type select's value for a stored type: a known type in any case or spacing ("Tax",
  // " payment ") selects its own option ('tax', 'payment'); anything else is kept as typed
  // (trimmed) and gets its own "(as entered)" option from typeOptions(). Never '' for a stored
  // type, so an untouched Edit + Save never blanks it (W2-15 review C-1).
  function typeSelectValue(current) {
    var c = current == null ? '' : String(current).trim();
    return TYPES.indexOf(c.toLowerCase()) >= 0 ? c.toLowerCase() : c;
  }

  // The type select's options; an older free-typed type is kept as its own option so editing an
  // item never silently changes it.
  function typeOptions(current) {
    var out = TYPES.map(function (t) { return { value: t, label: TYPE_LABELS[t] }; });
    var c = current == null ? '' : String(current).trim();
    if (c && TYPES.indexOf(c.toLowerCase()) < 0) out.push({ value: c, label: c + ' (as entered)' });
    return out;
  }

  // The company select's options for the entities the caller can see, plus the item's own
  // company when it is not among them (the list failed to load, the company was removed, or
  // the caller's access to it changed): it is kept as its own option so an untouched Edit +
  // Save sends it back unchanged instead of unlinking the item (W2-15 review C-2).
  function entityOptions(entities, current) {
    var out = [], seen = false, c = current == null ? '' : String(current);
    (entities || []).forEach(function (e) {
      if (!e || !e.code) return;
      if (e.code === c) seen = true;
      out.push({ value: e.code, label: e.name || e.code });
    });
    if (c && !seen) out.push({ value: c, label: c + ' (not in your company list)' });
    return out;
  }

  // source_id -> due_date for the server's recurring projections (GET /api/deadlines rows).
  function nextDates(deadlines) {
    var out = {};
    (deadlines || []).forEach(function (d) {
      if (d && d.source_kind === 'recurring' && d.source_id && d.due_date) {
        out[String(d.source_id)] = String(d.due_date).slice(0, 10);
      }
    });
    return out;
  }

  // What the NEXT column says. `next` is nextDates() or null when the deadlines could not be read.
  function nextLabel(r, next) {
    if (!r || !r.cadence) return 'Not scheduled';
    if (next == null) return 'Could not load';
    var due = next[String(r.id)];
    return due ? fmtDate(due) : 'Not on the calendar yet';
  }

  function entityName(code, entities) {
    if (!code) return 'Not company-specific';
    for (var i = 0; i < (entities || []).length; i++) {
      var e = entities[i];
      if (e && e.code === code) return e.name || code;
    }
    return code;
  }

  /* The request body from the form's values.
       form: {item, cadence, day, type, entity_code, acct, anchor_date, autopay, hard}  (strings /
             booleans as read from the inputs; day is the select's value, '' when none)
       original: null for a new item, else the item being edited.
     New item: blanks are left out (unknown stays unknown); a weekly Monday (day "0") is sent as 0.
     Edit: every field is sent, a blank as null, so clearing a field clears it on the server;
     details keeps any other keys the item already carried. */
  function buildPayload(form, original) {
    var f = form || {};
    var editing = !!original;
    var out = {};
    function put(key, val, blank) {
      if (blank) { if (editing) out[key] = null; } else { out[key] = val; }
    }
    var item = String(f.item == null ? '' : f.item).trim();
    out.item = item;
    var cad = CADENCES.indexOf(f.cadence) >= 0 ? f.cadence : '';
    put('cadence', cad, !cad);
    var dayStr = String(f.day == null ? '' : f.day).trim();
    var day = dayStr === '' ? null : Number(dayStr);
    var dayOk = day !== null && isInt(day) && (cad === 'weekly' ? (day >= 0 && day <= 6)
                                                               : (day >= 1 && day <= DAY_CLAMP));
    put('day', day, !(cad && dayOk));
    var ty = String(f.type == null ? '' : f.type).trim();
    // An untouched type on an edit goes back exactly as stored ("Tax" stays "Tax").
    if (editing && ty && original.type != null && typeSelectValue(original.type) === ty) {
      ty = original.type;
    }
    put('type', ty, !ty);
    var ec = String(f.entity_code == null ? '' : f.entity_code).trim();
    put('entity_code', ec, !ec);
    if (editing) {
      out.autopay = f.autopay ? true : (original.autopay == null ? null : false);
      out.hard = f.hard ? true : (original.hard == null ? null : false);
    } else {
      if (f.autopay) out.autopay = true;
      if (f.hard) out.hard = true;
    }
    var det = {};
    var prior = editing ? details(original) : {};
    Object.keys(prior).forEach(function (k) { det[k] = prior[k]; });
    var acct = String(f.acct == null ? '' : f.acct).trim();
    if (acct) det.acct = acct; else delete det.acct;
    var anchor = String(f.anchor_date == null ? '' : f.anchor_date).trim();
    if (anchor && parseIso(anchor)) det[ANCHOR_KEY] = anchor; else delete det[ANCHOR_KEY];
    if (Object.keys(det).length) out.details = det;
    else if (editing && Object.keys(prior).length) out.details = null;
    return out;
  }

  // A plain-English problem with the form, or '' when it can be sent.
  function formProblem(form) {
    var f = form || {};
    if (!String(f.item == null ? '' : f.item).trim()) return 'An item name is required.';
    var a = String(f.anchor_date == null ? '' : f.anchor_date).trim();
    if (a && !parseIso(a)) return 'The start date is not a real date.';
    return '';
  }

  var api = {
    WEEKDAYS: WEEKDAYS, TYPES: TYPES, CADENCES: CADENCES, DAY_CLAMP: DAY_CLAMP,
    esc: esc, ordinal: ordinal, parseIso: parseIso, fmtDate: fmtDate, weekdayName: weekdayName,
    anchorOf: anchorOf, cadenceLabel: cadenceLabel, dayOptions: dayOptions, dayHint: dayHint,
    daySelectValue: daySelectValue, typeOptions: typeOptions, typeSelectValue: typeSelectValue,
    entityOptions: entityOptions, nextDates: nextDates,
    nextLabel: nextLabel, entityName: entityName, buildPayload: buildPayload,
    formProblem: formProblem,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FLRecurringLogic = api;
})(this);
