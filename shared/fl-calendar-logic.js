/* ════════════════════════════════════════════════════════════════
   fl-calendar-logic.js — the Calendar screen's pure helpers (W2-13). No DOM, no network.

   Lives at shared/fl-calendar-logic.js and is in the service worker's precache list (sw.js ASSETS).
   The Calendar page loads it before its own script; tests/calendar_logic.test.js runs it in node.

   What is here, and why:
     · sources   every calendar row the SERVER keeps from another record carries `source_kind`
                 (insurance, recurring, a loan record, ...). sourceInfo() names that record in plain
                 words and the tile it lives on. A row with a source_kind is machine-owned: the server
                 refuses to edit, complete or delete it (409), so the screen offers none of that.
     · dedupe    the screen shows the server's rows only. It used to add a second insurance renewal
                 and loan maturity from its own reads of the Insurance and Loans lists, and a second
                 date for every recurring item; those are gone. dedupe() is the guard that keeps one
                 row per id and one row per source record.
     · overdue   splitDeadlines() sorts the rows into upcoming, overdue, done, and "stale": a recurring
                 item's date that has passed. The job that moves those forward is not running yet, so
                 such a row is not called overdue; the Repeating list says "Was due ..." for it.
     · weekday   the server and the Recurring screen count weekdays 0 = Monday. WEEKDAYS and
                 weekdayIndex() count the same way (a browser's getDay() counts 0 = Sunday).
     · who       canChangeDeadline / canDeleteMachineRow / canChangeEvent / canActOnDraft mirror the
                 server's rules so the screen does not offer a button that is sure to be refused.
                 They are not access control: the server decides every request. When the person's
                 role cannot be read (GET /api/me not deployed or not answering) the screen keeps
                 its old behaviour and lets the server answer.
     · forms     buildProposal (Add appointment: propose, then approve), deadlinePatch and eventPatch
                 (send only what changed), isoWithOffset (a local date and time as an ISO string with
                 the person's own UTC offset).
     · words     errorWords() turns a failed {ok, status, data} answer into plain English.
   Every value that reaches the page goes through esc(), which escapes all five characters.
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  var WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];   // 0 = Monday
  var MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // source_kind -> the record a date comes from, in plain words, and the tile that holds it. The keys
  // are the generators' own SOURCE_KIND constants on the server (src/services/*_deadline.py).
  var SOURCES = {
    insurance: { label: 'From Insurance', layer: 'insurance' },
    recurring: { label: 'From Recurring', layer: 'recurring' },
    compliance: { label: 'From Compliance', layer: 'compliance' },
    legal: { label: 'From Legal', layer: 'legal' },
    payable: { label: 'From a bill in Payables', layer: 'vendors-payables' },
    lease: { label: 'From a lease', layer: 'rent-roll' },
    goal: { label: 'From Goals', layer: 'goals-growth' },
    punch: { label: 'From Punch List', layer: 'punch-list' },
    entity_annual_report: { label: 'From the company\'s filing details', layer: 'entities' },
    admin_record_loan: { label: 'From a loan record', layer: 'loans-lenders' },
    admin_record_coi: { label: 'From a vendor\'s insurance certificate', layer: 'vendors-professionals' },
    // W4-10: a 1031 exchange's 45-day and 180-day dates. The board has no 1031 screen yet, so there is no tile to open.
    exchange_1031_identify: { label: 'From a 1031 exchange', layer: null },
    exchange_1031_close: { label: 'From a 1031 exchange', layer: null }
  };
  var OTHER_SOURCE = { label: 'Kept from another record', layer: null };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function isDateStr(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s); }
  function isTimeStr(s) { return typeof s === 'string' && /^\d{2}:\d{2}$/.test(s); }
  // a Date -> its LOCAL calendar day "YYYY-MM-DD"
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function hhmm(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function dayOf(v) { return v == null ? '' : String(v).slice(0, 10); }

  // ── weekdays, counted 0 = Monday as the server does ──
  function weekdayIndex(ds) {
    if (!isDateStr(ds)) return null;
    var d = new Date(ds + 'T00:00:00');
    if (isNaN(d)) return null;
    return (d.getDay() + 6) % 7;
  }
  function weekdayName(ds) { var i = weekdayIndex(ds); return i == null ? '' : WEEKDAYS[i]; }
  // "Thursday, Dec 10, 2026"
  function longDay(ds) {
    if (!isDateStr(ds)) return '';
    var y = +ds.slice(0, 4), m = +ds.slice(5, 7), d = +ds.slice(8, 10);
    if (m < 1 || m > 12) return '';
    return weekdayName(ds) + ', ' + MONTHS_SHORT[m - 1] + ' ' + d + ', ' + y;
  }
  // whole days from `from` to `to` (both "YYYY-MM-DD"), by calendar day, never by clock hours
  function daysBetween(from, to) {
    if (!isDateStr(from) || !isDateStr(to)) return null;
    var a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
    var b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
    return Math.round((b - a) / 86400000);
  }
  // "YYYY-MM-DD" plus n calendar days -> "YYYY-MM-DD" (null for a bad day)
  function addDays(ds, n) {
    if (!isDateStr(ds) || typeof n !== 'number' || !isFinite(n)) return null;
    var d = new Date(Date.UTC(+ds.slice(0, 4), +ds.slice(5, 7) - 1, +ds.slice(8, 10) + n));
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  function lateWords(due, today) {
    var n = daysBetween(due, today);
    if (n == null || n <= 0) return '';
    return n === 1 ? '1 day late' : n + ' days late';
  }

  // ── sources ──
  // `IS NOT NULL`, as the server reads it: an empty source_kind is still machine-owned there.
  function isMachineOwned(row) { return !!row && row.source_kind != null; }
  function sourceInfo(kind) {
    if (kind == null) return { machine: false, label: 'Added by hand', layer: null };
    var k = String(kind).trim().toLowerCase();
    var s = Object.prototype.hasOwnProperty.call(SOURCES, k) ? SOURCES[k] : OTHER_SOURCE;
    return { machine: true, label: s.label, layer: s.layer };
  }
  function isDone(row) { return !!(row && row.completed_at); }

  // One row per id, and one row per source record (kind + id). The server keeps one calendar row per
  // record; if it ever sent two, the soonest is kept. Rows without an id or a due date are dropped.
  function dedupe(rows) {
    var byId = {}, bySource = {}, out = [];
    (Array.isArray(rows) ? rows : []).forEach(function (r) {
      if (!r || r.id == null || !isDateStr(dayOf(r.due_date))) return;
      var id = String(r.id);
      if (byId[id]) return;
      if (isMachineOwned(r) && r.source_id != null) {
        var key = String(r.source_kind) + '|' + String(r.source_id);
        var prev = bySource[key];
        if (prev) {
          if (dayOf(r.due_date) < dayOf(prev.due_date)) { out[out.indexOf(prev)] = r; bySource[key] = r; byId[id] = true; }
          return;
        }
        bySource[key] = r;
      }
      byId[id] = true;
      out.push(r);
    });
    return out;
  }

  // {upcoming, overdue, done, stale}, each sorted by date (done: most recently done first).
  //   done      completed_at is set (only a person's own rows can be marked done)
  //   upcoming  due today or later
  //   overdue   due before today and not done
  //   stale     a recurring item's date that has passed: the job that moves it forward is not
  //             running yet, so it is not called overdue (the Repeating list says "Was due ...")
  function splitDeadlines(rows, today) {
    var out = { upcoming: [], overdue: [], done: [], stale: [] };
    dedupe(rows).forEach(function (r) {
      var due = dayOf(r.due_date);
      if (isDone(r)) out.done.push(r);
      else if (due >= today) out.upcoming.push(r);
      else if (r.source_kind === 'recurring') out.stale.push(r);
      else out.overdue.push(r);
    });
    var byDue = function (a, b) { var x = dayOf(a.due_date), y = dayOf(b.due_date); return x < y ? -1 : (x > y ? 1 : 0); };
    out.upcoming.sort(byDue); out.overdue.sort(byDue); out.stale.sort(byDue);
    out.done.sort(function (a, b) { var x = String(a.completed_at), y = String(b.completed_at); return x < y ? 1 : (x > y ? -1 : 0); });
    return out;
  }

  // ── who may do what (mirrors the server; the server decides) ──
  // `me` = the GET /api/me answer, or null when it could not be read (then: offer it, the server answers).
  function known(me) { return !!(me && typeof me === 'object' && 'role' in me); }
  function isGenesis(me) { return known(me) && (me.is_genesis === true || me.role === 'genesis'); }
  function isOwner(me) { return known(me) && me.role === 'owner'; }
  function sameUser(me, id) { return known(me) && id != null && me.user_id != null && String(me.user_id) === String(id); }
  // a person's own deadline: its creator, or genesis (PATCH and DELETE on /api/deadlines)
  function canChangeDeadline(row, me) {
    if (!row || isMachineOwned(row)) return false;
    if (!known(me)) return true;
    return isGenesis(me) || sameUser(me, row.created_by);
  }
  // a machine-owned row: only genesis may delete one (the server's break-glass for a row whose record
  // is gone). A recurring item's row is deleted only when that item is gone: the job would put it back.
  function canDeleteMachineRow(row, me, recurringItemExists) {
    if (!isMachineOwned(row)) return false;
    if (row.source_kind === 'recurring' && recurringItemExists) return false;
    return !known(me) || isGenesis(me);
  }
  // an FL appointment: the person who added it, or the owner (PATCH / cancel on /api/calendar/events)
  function canChangeEvent(ev, me) {
    if (!ev || ev.cancelled) return false;
    if (!known(me)) return true;
    return isOwner(me) || sameUser(me, ev.created_by);
  }
  // a waiting draft: the person who asked for it, or the owner (approve / reject)
  function canActOnDraft(d, me) {
    if (!d || d.status !== 'pending') return false;
    if (!known(me)) return true;
    return isOwner(me) || sameUser(me, d.requested_by);
  }
  // W5-07: checking Google for a stuck draft is the requester's or the owner's (the server's same row rule)
  function canCheckDraft(d, me) {
    if (!d || (d.status !== 'failed' && d.status !== 'committing')) return false;
    if (!known(me)) return true;
    return isOwner(me) || sameUser(me, d.requested_by);
  }
  // the subscribe link is the owner's to make and turn off
  function canManageFeed(me) { return !known(me) || isOwner(me); }

  // ── FL appointments ──
  function eventStart(ev) { var d = new Date(ev && ev.start_at); return isNaN(d) ? null : d; }
  function eventDay(ev) { var d = eventStart(ev); return d ? ymd(d) : ''; }
  function timeWords(d) {
    var h = d.getHours(), m = d.getMinutes(), ap = h < 12 ? 'AM' : 'PM', h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + ':' + pad(m) + ' ' + ap;
  }
  // "9:00 AM to 10:30 AM"
  function eventTimeWords(ev) {
    var s = eventStart(ev), e = new Date(ev && ev.end_at);
    if (!s) return '';
    return timeWords(s) + (isNaN(e) ? '' : ' to ' + timeWords(e));
  }
  // events still on the calendar, from today on, soonest first
  function upcomingEvents(list, today) {
    return (Array.isArray(list) ? list : []).filter(function (ev) {
      return ev && !ev.cancelled && eventDay(ev) >= today;
    }).sort(function (a, b) { return eventStart(a) - eventStart(b); });
  }
  // drafts still waiting for a yes, oldest first (GET /api/calendar/pending returns every status)
  function pendingDrafts(list) {
    return (Array.isArray(list) ? list : []).filter(function (d) { return d && d.status === 'pending'; })
      .sort(function (a, b) { var x = String(a.created_at || ''), y = String(b.created_at || ''); return x < y ? -1 : (x > y ? 1 : 0); });
  }
  // W5-07 (RC-4): a Google draft whose add was interrupted is parked 'failed', or left 'committing' by a crash; only
  // POST /pending/{id}/reconcile settles it. The server keeps no difference between "parked for a check" and "closed
  // after a check", so these are shown for STUCK_DAYS after they were asked for, newest first, then left out.
  var STUCK_DAYS = 30, STUCK_STALE_MS = 10 * 60 * 1000;   // the server's reconcile window for 'committing' is 10 minutes
  function stuckDrafts(list, now) {
    var t = now instanceof Date ? now.getTime() : Number(now);
    if (!isFinite(t)) t = Date.now();
    return (Array.isArray(list) ? list : []).filter(function (d) {
      if (!d || (d.status !== 'failed' && d.status !== 'committing')) return false;
      var c = new Date(d.created_at).getTime();
      return isNaN(c) || t - c <= STUCK_DAYS * 86400000;
    }).sort(function (a, b) { var x = String(a.created_at || ''), y = String(b.created_at || ''); return x < y ? 1 : (x > y ? -1 : 0); });
  }
  // a 'committing' claim younger than the server's window is still being added: no check yet
  function stillAdding(d, now) {
    if (!d || d.status !== 'committing') return false;
    var c = new Date(d.claimed_at).getTime(), t = now instanceof Date ? now.getTime() : Number(now);
    if (isNaN(c) || !isFinite(t)) return false;
    return t - c <= STUCK_STALE_MS;
  }
  function isGoogleDraft(d) { return ((d && d.target) || 'google') === 'google'; }
  // GET /api/connections/status -> whether a Google draft can be approved now: 'unknown' (not readable: neutral words),
  // 'off' (the calendar_write_enabled switch), 'not_connected', 'read_only' (no write scope granted), 'ready'.
  var CAL_WRITE_SCOPES = ['https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/calendar.events'];
  function googleWriteState(s) {
    if (!s || typeof s !== 'object' || !s.switches || typeof s.switches !== 'object') return 'unknown';
    var sw = s.switches.calendar_write_enabled;
    if (!sw || typeof sw.on !== 'boolean') return 'unknown';
    if (sw.on !== true) return 'off';
    var g = s.google;
    if (!g || typeof g !== 'object' || g.available === false || g.state) return 'unknown';
    if (g.connected !== true) return 'not_connected';
    var have = Array.isArray(g.scopes) ? g.scopes.map(String) : String(g.scopes == null ? '' : g.scopes).split(/\s+/).filter(Boolean);
    return CAL_WRITE_SCOPES.some(function (x) { return have.indexOf(x) >= 0; }) ? 'ready' : 'read_only';
  }
  var GOOGLE_DRAFT_WORDS = {
    off: 'This one would go to Google Calendar, which is not turned on yet. Approving it will not work until it is.',
    not_connected: 'This one would go to Google Calendar, but Google is not connected. Approving it will not work until Google is connected in Connections.',
    read_only: 'This one would go to Google Calendar, but Google has only given read access. Approving it will not work until the account owner allows calendar writing in Connections.',
    ready: 'Approving it adds it to your Google Calendar.',
    unknown: 'This one would go to Google Calendar. Approving it works only once calendar writing is turned on and allowed in Connections.'
  };
  function googleDraftWords(state) { return GOOGLE_DRAFT_WORDS[state] || GOOGLE_DRAFT_WORDS.unknown; }
  // the answer to POST /pending/{id}/reconcile, in plain words: {ok, settled, words}
  function reconcileWords(r, name) {
    name = String(name || 'this appointment');
    var d = (r && r.data) || {};
    if (r && r.ok && d.status === 'committed') return { ok: true, settled: 'committed', words: 'Found in Google: ' + name + '. It is marked as added.' };
    if (r && r.ok && d.status === 'failed') return { ok: true, settled: 'failed', words: 'Google has no event for ' + name + ', so nothing was created. Propose it again if you still want it.' };
    if (r && r.ok) return { ok: true, settled: '', words: 'Checked. Reload to see the latest.' };
    if (r && r.status === 409 && detailText(d) === 'nothing to reconcile')
      return { ok: false, settled: '', words: 'Nothing to check: it is not waiting on Google (it may still be being added). Reload to see the latest.' };
    if (r && r.status === 409) return { ok: false, settled: '', words: errorWords(r) };
    return { ok: false, settled: '', words: 'Not checked. ' + errorWords(r) };
  }
  function draftWhen(d) {
    var p = (d && d.proposed) || {};
    var s = new Date(p.start_iso), e = new Date(p.end_iso);
    if (isNaN(s)) return 'Time not readable';
    return longDay(ymd(s)) + ', ' + timeWords(s) + (isNaN(e) ? '' : ' to ' + timeWords(e));
  }
  var DRAFT_SOURCES = { calendar: 'the Calendar screen', sms: 'a text message', chat: 'a chat with TARS' };
  function draftFrom(d, me) {
    var who = sameUser(me, d && d.requested_by) ? 'you' : 'someone on your team';
    var src = d && d.source ? (DRAFT_SOURCES[String(d.source).toLowerCase()] || String(d.source)) : '';
    return 'Asked for by ' + who + (src ? ', from ' + src : '');
  }

  // a local date + time -> "YYYY-MM-DDTHH:MM:00±HH:MM". offsetMinutes is what Date#getTimezoneOffset()
  // gives for that moment (minutes BEHIND UTC: 360 = UTC-06:00).
  function isoWithOffset(ds, tm, offsetMinutes) {
    if (!isDateStr(ds) || !isTimeStr(tm)) return null;
    var off = -Math.round(Number(offsetMinutes) || 0), sign = off < 0 ? '-' : '+';
    off = Math.abs(off);
    return ds + 'T' + tm + ':00' + sign + pad(Math.floor(off / 60)) + ':' + pad(off % 60);
  }
  function offsetFor(ds, tm) {
    var d = new Date(ds + 'T' + tm + ':00');
    return isNaN(d) ? 0 : d.getTimezoneOffset();
  }

  // Add appointment form -> {ok, payload} for POST /api/calendar/propose, or {ok:false, error}.
  // `offsetOf(date, time)` gives the UTC offset (defaults to this device's).
  function buildProposal(f, offsetOf) {
    f = f || {}; offsetOf = offsetOf || offsetFor;
    var title = String(f.title == null ? '' : f.title).trim().replace(/\s+/g, ' ');
    if (!title) return { ok: false, error: 'Give the appointment a name.' };
    if (title.length > 500) return { ok: false, error: 'Keep the name under 500 characters.' };
    var ds = String(f.date || '').trim(), st = String(f.start || '').trim(), et = String(f.end || '').trim();
    if (!isDateStr(ds)) return { ok: false, error: 'Pick the day.' };
    if (!isTimeStr(st)) return { ok: false, error: 'Pick a start time.' };
    if (!isTimeStr(et)) return { ok: false, error: 'Pick an end time.' };
    if (et <= st) return { ok: false, error: 'The end time has to be after the start time.' };
    var payload = {
      summary: title,
      start_iso: isoWithOffset(ds, st, offsetOf(ds, st)),
      end_iso: isoWithOffset(ds, et, offsetOf(ds, et)),
      source: 'calendar',
      target: 'fl'
    };
    var loc = String(f.location == null ? '' : f.location).trim(), notes = String(f.notes == null ? '' : f.notes).trim();
    if (loc) payload.location = loc.slice(0, 500);
    if (notes) payload.description = notes.slice(0, 2000);
    return { ok: true, payload: payload };
  }

  var DEADLINE_TYPES = ['filing', 'loan', 'insurance', 'lease', 'tax', 'other'];
  // inline edit of a person's deadline -> {ok, patch} with only the changed fields, or {ok:false, error}
  function deadlinePatch(row, f) {
    row = row || {}; f = f || {};
    var item = String(f.item == null ? '' : f.item).trim();
    if (!item) return { ok: false, error: 'The item needs a name.' };
    var due = String(f.due_date || '').trim();
    if (!isDateStr(due)) return { ok: false, error: 'Pick a due date.' };
    var type = String(f.type == null ? '' : f.type);
    if (type && DEADLINE_TYPES.indexOf(type) < 0) return { ok: false, error: 'Pick a type from the list.' };
    var patch = {};
    if (item !== String(row.item == null ? '' : row.item)) patch.item = item;
    if (due !== dayOf(row.due_date)) patch.due_date = due;
    if ((type || null) !== (row.type || null)) patch.type = type || null;
    if (!!f.hard !== !!row.hard) patch.hard = !!f.hard;
    return { ok: true, patch: patch };
  }
  // inline edit of an FL appointment -> {ok, patch} with only the changed fields, or {ok:false, error}
  // The form has a Day and an End day: an appointment can run past midnight or over several days (a
  // draft approved from chat or a text can have any end after its start). Each end is compared with
  // the form's own starting values, so a title-only edit never moves the end. When an appointment
  // (one-day, overnight or several days) is moved to another day and its End day is left alone,
  // the end moves by the same number of days, so the appointment keeps its length.
  function eventPatch(ev, f, offsetOf) {
    ev = ev || {}; f = f || {}; offsetOf = offsetOf || offsetFor;
    var title = String(f.title == null ? '' : f.title).trim().replace(/\s+/g, ' ');
    if (!title) return { ok: false, error: 'Give the appointment a name.' };
    var orig = eventFormValues(ev);
    var ds = String(f.date || '').trim(), st = String(f.start || '').trim(), et = String(f.end || '').trim();
    var de = String(f.endDate == null ? '' : f.endDate).trim() || ds;
    if (f.endDate != null && de === orig.endDate && isDateStr(orig.date) && isDateStr(ds) && ds !== orig.date) {
      de = addDays(orig.endDate, daysBetween(orig.date, ds)) || de;
    }
    if (!isDateStr(ds) || !isTimeStr(st) || !isTimeStr(et)) return { ok: false, error: 'Pick the day, a start time and an end time.' };
    if (!isDateStr(de)) return { ok: false, error: 'Pick the day it ends.' };
    if (de + 'T' + et <= ds + 'T' + st) return { ok: false, error: 'The end time has to be after the start time.' };
    var patch = {};
    if (title !== String(ev.summary == null ? '' : ev.summary)) patch.summary = title;
    if (ds !== orig.date || st !== orig.start) patch.start_at = isoWithOffset(ds, st, offsetOf(ds, st));
    if (de !== orig.endDate || et !== orig.end) patch.end_at = isoWithOffset(de, et, offsetOf(de, et));
    var loc = String(f.location == null ? '' : f.location).trim();
    if ((loc || null) !== (ev.location || null)) patch.location = loc || null;
    return { ok: true, patch: patch };
  }
  // the edit form's starting values for an appointment, in local time
  function eventFormValues(ev) {
    var s = eventStart(ev), e = new Date(ev && ev.end_at);
    return { title: (ev && ev.summary) || '', date: s ? ymd(s) : '', start: s ? hhmm(s) : '',
             endDate: isNaN(e) ? '' : ymd(e), end: isNaN(e) ? '' : hhmm(e), location: (ev && ev.location) || '' };
  }

  // a failed {ok, status, data} answer in plain words
  function detailText(data) {
    var d = data && data.detail;
    if (typeof d === 'string') return d;
    if (Array.isArray(d)) return d.map(function (x) { return x && x.msg ? String(x.msg) : ''; }).filter(Boolean).join('; ');
    return '';
  }
  function sentence(s) { s = String(s || '').trim(); if (!s) return ''; s = s.charAt(0).toUpperCase() + s.slice(1); return /[.!?]$/.test(s) ? s : s + '.'; }
  function errorWords(r) {
    var status = r ? r.status : 0, det = detailText(r && r.data);
    if (status === 0) return "Couldn't reach Foundation Layer. Check your connection and try again.";
    if (status === 401) return 'Your session has expired. Sign in again.';
    if (status === 403) return det ? 'Not allowed: ' + sentence(det) : "You don't have permission to do that.";
    if (status === 404) return det ? 'Not found: ' + sentence(det) : 'That is no longer there. Reload to see the latest.';
    if (status === 409) return det ? sentence(det) : 'That could not be done in its current state. Reload to see the latest.';
    if (status === 422) return 'Some of that was not accepted' + (det ? ': ' + sentence(det) : '.');
    if (status === 503) {
      if (r && r.data && r.data.error === 'database_update_needed') return 'This needs a database update that has not been applied yet.';
      return det ? 'Not turned on yet: ' + sentence(det) : 'Foundation Layer is unavailable right now. Try again in a minute.';
    }
    if (status === 502) return det ? sentence(det) : 'A connected service had trouble. Try again in a minute.';
    return 'Something went wrong (code ' + status + ').' + (r && r.data && r.data.request_id ? ' Reference: ' + r.data.request_id : '');
  }

  var api = {
    WEEKDAYS: WEEKDAYS, SOURCES: SOURCES, DEADLINE_TYPES: DEADLINE_TYPES,
    esc: esc, ymd: ymd, weekdayIndex: weekdayIndex, weekdayName: weekdayName, longDay: longDay,
    daysBetween: daysBetween, lateWords: lateWords,
    isMachineOwned: isMachineOwned, sourceInfo: sourceInfo, isDone: isDone, dedupe: dedupe,
    splitDeadlines: splitDeadlines,
    canChangeDeadline: canChangeDeadline, canDeleteMachineRow: canDeleteMachineRow,
    canChangeEvent: canChangeEvent, canActOnDraft: canActOnDraft, canCheckDraft: canCheckDraft, canManageFeed: canManageFeed,
    eventDay: eventDay, eventTimeWords: eventTimeWords, upcomingEvents: upcomingEvents,
    pendingDrafts: pendingDrafts, draftWhen: draftWhen, draftFrom: draftFrom,
    stuckDrafts: stuckDrafts, stillAdding: stillAdding, isGoogleDraft: isGoogleDraft, googleWriteState: googleWriteState,
    googleDraftWords: googleDraftWords, reconcileWords: reconcileWords,
    isoWithOffset: isoWithOffset, buildProposal: buildProposal, deadlinePatch: deadlinePatch,
    eventPatch: eventPatch, eventFormValues: eventFormValues, errorWords: errorWords
  };
  if (!root.flCalLogic) root.flCalLogic = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
