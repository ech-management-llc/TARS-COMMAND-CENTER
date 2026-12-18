/* ════════════════════════════════════════════════════════════════
   maintenance.js — the Maintenance screen (W2-23).

   Reads and writes only through the shared API helper (flApi.callX and the helpers in
   shared/fl-api.js); never a hand-rolled fetch with a token. Every value reaching the page goes
   through WOLogic.esc (all five characters). No inline event handlers: one delegated listener
   per event type, reading data-* attributes.

   What the screen does:
   • lists the jobs with plain-word labels (shared/fl-labels.js) and today's flags: open too long
     (escalate_days), past the emergency window (emergency_sla_hours, urgent jobs), past the due
     date, over the approval line (approval_threshold) — the knobs come from the tile settings
     bar (shared/fl-tile-settings.js) and fall back to its defaults;
   • an edit drawer for every field: summary, property, company, status, priority, due date,
     opened date, vendor (vendor_id, picked from Vendors & Professionals records), the old
     free-text vendor name, renovation project (reno_project_id), est. cost, reported by, notes.
     Only what changed is sent (WOLogic.buildPatch);
   • the job's bills (GET /api/payables?work_order_id=) and, once the job is Done, "Create bill"
     (POST /api/payables, status unpaid — a record of money owed; nothing is paid from here);
   • the job's photos and documents (GET /api/documents?target=work_order:<id>), with attach =
     upload + link to the work order. A reader who sees the job only through its property gets
     the honest "not shown to you" sentence (TD-195, assumed no).
   • Send to vendor (W5-06b), in the drawer when the saved job has a vendor: GET
     /api/work-orders/{id}/dispatch/preview shows the message, each channel's availability, its
     MASKED destination and reason, and whether Send can work. A person picks a channel, may add a
     note (300 characters at most), confirms, and only then POST /api/work-orders/{id}/dispatch
     {channel, note, resend} goes out. There is no recipient box: the server reads the phone or email
     from the vendor record (a text also needs the vendor's sms_consent). It is SWITCHED OFF on the
     server (wo_dispatch_enabled, plus the text and email switches); the screen prints the server's
     own reason and never claims a send it was not told about.
   ════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  var L = window.WOLogic;
  var LB = window.FLLabels;
  var esc = L.esc;

  var S = {
    wos: [], props: [], entities: [],
    vendors: null, vendorsNote: '', projects: null, projectsNote: '',
    knobs: null, editId: null, editDrawn: null,
    listState: 'loading',          // 'loading' | 'ok' | 'error': rows and counts are drawn only when 'ok'
    bills: null, billsNote: '', billFormOpen: false, docs: null,
    disp: null,                    // the Send-to-vendor section: {state, preview, note, confirm, busy, msg, again}
    now: null                      // tests pin "now"; the page uses the clock
  };

  function $(id) { return document.getElementById(id); }
  function now() { return S.now != null ? new Date(S.now) : new Date(); }
  function lbl(group, v, empty) {
    if (LB) return LB.label(group, v, empty);
    return v == null || v === '' ? (empty || '') : String(v);
  }
  function authed() { return !!(window.flApi && flApi.authed && flApi.authed()); }
  function api(method, path, body) {
    if (!(window.flApi && flApi.callX)) return Promise.resolve({ ok: false, status: 0, data: null });
    return Promise.resolve(flApi.callX(method, path, body)).catch(function () {
      return { ok: false, status: 0, data: null };
    });
  }
  function ownOrigin(){ var o = window.location && window.location.origin; return (o && o !== 'null') ? o : '/'; }   // the board's own origin ('/' = same origin)
  function flOpen(id) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'tcc:open-layer', layer: id }, ownOrigin());
      }
    } catch (e) {}
  }
  function find(id) { return L.findById(S.wos, id); }
  // The refusal words for a change to a job that is still listed (S-2: a 404 on a job with a
  // property is the strict row-edit rule, not "not found").
  function errFor(r, verb, id) {
    var w = find(id);
    return L.errText(r, verb, { viaProperty: !!(w && w.property_id) });
  }
  function propAddr(id) {
    var p = L.findById(S.props, id);
    return p ? (p.address || '(no address)') : 'A property you cannot see';
  }
  function money(n) {
    if (n == null || n === '' || !isFinite(Number(n))) return null;
    return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }
  function msgHtml(kind, text) {
    if (!text) return '';
    return kind ? '<span class="' + kind + '">' + esc(text) + '</span>' : esc(text);
  }
  function setHtml(id, html) { var el = $(id); if (el) el.innerHTML = html; }

  // ── select options ──────────────────────────────────────────────────────────────────────────
  // A stored value this account cannot list is kept as its own choice, so opening and saving a job
  // never quietly unlinks a property, company, vendor or project it cannot see.
  function optionsHtml(list, cur, valueOf, labelOf, blankLabel) {
    var html = '<option value="">' + esc(blankLabel) + '</option>', seen = false;
    (list || []).forEach(function (x) {
      var v = String(valueOf(x));
      var sel = cur != null && cur !== '' && String(cur) === v;
      if (sel) seen = true;
      html += '<option value="' + esc(v) + '"' + (sel ? ' selected' : '') + '>' + esc(labelOf(x)) + '</option>';
    });
    if (cur != null && cur !== '' && !seen) {
      html += '<option value="' + esc(cur) + '" selected>(current — not in your list)</option>';
    }
    return html;
  }
  function enumOptions(group, cur, blankLabel) {
    var list = LB ? LB.options(group) : [];
    var html = blankLabel != null ? '<option value="">' + esc(blankLabel) + '</option>' : '', seen = false;
    list.forEach(function (o) {
      var sel = cur != null && String(cur) === o.value;
      if (sel) seen = true;
      html += '<option value="' + esc(o.value) + '"' + (sel ? ' selected' : '') + '>' + esc(o.label) + '</option>';
    });
    if (cur != null && cur !== '' && !seen) {
      html += '<option value="' + esc(cur) + '" selected>' + esc(lbl(group, cur)) + '</option>';
    }
    return html;
  }
  function propOptions(cur, blank) { return optionsHtml(S.props, cur, function (p) { return p.id; }, function (p) { return p.address || '(no address)'; }, blank); }
  function entityOptions(cur, blank) { return optionsHtml(S.entities, cur, function (e) { return e.code; }, function (e) { return (e.name || e.code) + ' (' + e.code + ')'; }, blank); }
  function vendorOptions(cur, blank) { return optionsHtml(S.vendors, cur, function (v) { return v.id; }, function (v) { return v.label || '(unnamed vendor)'; }, blank); }
  function projectOptions(cur, blank) {
    return optionsHtml(S.projects, cur, function (p) { return p.id; }, function (p) {
      return (p.name || '(unnamed project)') + (p.status ? ' · ' + lbl('reno_project_status', p.status) : '');
    }, blank);
  }

  // ── signed out ──────────────────────────────────────────────────────────────────────────────
  function showAuth() {
    var expired = window.flApi && flApi.authExpired && flApi.authExpired();
    $('wo-live').style.display = 'none';
    var box = $('wo-auth'); box.style.display = 'block';
    box.innerHTML = '<div class="section-label">' + (expired ? 'SESSION EXPIRED' : 'SIGN IN REQUIRED') + '</div>' +
      '<div class="small">' + (expired
        ? 'Your session expired. <b>Sign in again</b> to view your work orders.'
        : '<b>Sign in to the Command Center</b> to view and manage your work orders.') + '</div>';
  }

  // ── the list ────────────────────────────────────────────────────────────────────────────────
  function renderRules() {
    var k = L.knobsOf(S.knobs);
    setHtml('wo-rules', 'Rules in use: a job open longer than <b>' + esc(k.escalate_days) + ' days</b> turns red · ' +
      'an emergency job must be handled within <b>' + esc(k.emergency_sla_hours) + ' hours</b> · ' +
      'a job estimated over <b>' + esc(money(k.approval_threshold)) + '</b> needs your OK. ' +
      '<span class="muted">Change them with the settings bar above.</span>');
  }

  function renderKpis() {
    if (S.listState !== 'ok') return;               // no counts for a list that has not loaded
    var k = L.kpis(S.wos, S.knobs, now());
    function tile(cls, name, v, t) {
      return '<div class="rule ' + cls + '"><div class="rn">' + name + '</div><div class="rv">' + v + '</div><div class="rt">' + t + '</div></div>';
    }
    setHtml('wo-kpis',
      tile(k.open ? 'ry' : 'rg', 'OPEN', k.open, 'active jobs') +
      tile(k.urgent ? 'rr' : 'rg', 'URGENT', k.urgent, 'emergencies open') +
      tile(k.late ? 'rr' : 'rg', 'LATE', k.late, 'past your limits') +
      tile(k.needsOk ? 'ry' : 'rg', 'NEEDS YOUR OK', k.needsOk, 'over the approval line') +
      tile(k.awaiting ? 'ry' : 'rg', 'WAITING ON VENDOR', k.awaiting, 'jobs') +
      tile('rg', 'DONE', k.done, 'completed'));
  }

  function statusSelect(w) {
    return '<select class="wo-in wo-statussel" data-status-id="' + esc(w.id) + '" ' +
      'style="padding:3px 6px;font-size:11.5px;width:auto" title="Change status (saves immediately)">' +
      enumOptions('work_order_status', w.status, null) + '</select>';
  }

  function flagTags(f) {
    var out = [];
    if (f.escalated) out.push('<span class="tag b-red">Open ' + esc(f.ageDays) + ' days</span>');
    if (f.slaBreached) out.push('<span class="tag b-red">Past the emergency window</span>');
    if (f.pastDue) out.push('<span class="tag b-red">Past due</span>');
    if (f.needsOk) out.push('<span class="tag b-yellow">Needs your OK</span>');
    return out.length ? '<div class="wo-flags" title="' + esc(f.reasons.join(' · ')) + '">' + out.join('') + '</div>' : '';
  }

  function rowHtml(w) {
    var f = L.flags(w, S.knobs, now());
    return '<tr class="' + (f.red ? 'wo-red' : '') + '" data-row="' + esc(w.id) + '">' +
      '<td><div style="font-weight:700">' + esc(L.summaryOf(w) || '(no summary)') + '</div>' + flagTags(f) + '</td>' +
      '<td class="small muted">' + (w.property_id ? '<button class="xref" type="button" data-open="property-file">' + esc(propAddr(w.property_id)) + '</button>' : '—') + '</td>' +
      '<td class="small">' + esc(L.vendorName(w, S.vendors) || '—') + '</td>' +
      '<td>' + esc(lbl('work_order_priority', w.priority, '—')) + '</td>' +
      '<td>' + statusSelect(w) + '</td>' +
      '<td>' + esc(w.due ? String(w.due).slice(0, 10) : '—') + '</td>' +
      '<td style="white-space:nowrap"><button type="button" class="wo-edit" data-edit="' + esc(w.id) + '">Edit</button> ' +
      '<button type="button" class="wo-del" data-del="' + esc(w.id) + '" title="Delete">🗑</button></td></tr>';
  }

  function renderRows() {
    // While loading, or after a refusal or failure, the Loading line or the error stays on screen:
    // an empty S.wos is not "No work orders yet" until the list has actually loaded (C-2).
    if (S.listState !== 'ok') return;
    var ld = $('wo-loading'); if (ld) ld.style.display = 'none';
    if (!S.wos.length) {
      setHtml('wo-rows', '<tr><td colspan="7" class="small muted" style="padding:8px 2px">No work orders yet. Add one below.</td></tr>');
      return;
    }
    setHtml('wo-rows', S.wos.map(rowHtml).join(''));
  }

  function renderAll() { renderRules(); renderKpis(); renderRows(); }

  function fillCreateSelects() {
    setHtml('wo_property', propOptions('', '— unassigned —'));
    setHtml('wo_entity', entityOptions('', '— not company-specific —'));
    setHtml('wo_vendor', vendorOptions('', '— no vendor yet —'));
    setHtml('wo_project', projectOptions('', '— not part of a project —'));
    var vh = $('wo_vendor_hint'), ph = $('wo_project_hint');
    if (vh) vh.textContent = S.vendors == null ? S.vendorsNote : (S.vendors.length ? '' : 'No vendors on file yet — add them in Vendors & Professionals.');
    if (ph) ph.textContent = S.projects == null ? S.projectsNote : (S.projects.length ? '' : 'No renovation projects yet.');
    if ($('wo_vendor')) $('wo_vendor').disabled = S.vendors == null;
    if ($('wo_project')) $('wo_project').disabled = S.projects == null;
  }

  // ── create ──────────────────────────────────────────────────────────────────────────────────
  function val(id) { var el = $(id); return el ? el.value : ''; }
  function readCreateForm() {
    var f = {
      summary: val('wo_summary'), property_id: val('wo_property'), entity_code: val('wo_entity'),
      status: val('wo_status'), priority: val('wo_priority'), due: val('wo_due'),
      est_cost: val('wo_cost'), reported_by: val('wo_reporter')
    };
    if (S.vendors != null) f.vendor_id = val('wo_vendor');
    if (S.projects != null) f.reno_project_id = val('wo_project');
    return f;
  }

  function save() {
    if (!authed()) { setHtml('wo-msg', msgHtml('err', 'Please sign in first.')); return; }
    var b = L.buildCreate(readCreateForm());
    if (b.errors.length) { setHtml('wo-msg', msgHtml('err', b.errors.join(' '))); return; }
    var btn = $('wo-savebtn'); btn.disabled = true; setHtml('wo-msg', 'Saving…');
    return api('POST', '/api/work-orders', b.payload).then(function (r) {
      btn.disabled = false;
      if (!r || !r.ok || !r.data) { setHtml('wo-msg', msgHtml('err', L.errText(r, 'saved'))); return; }
      setHtml('wo-msg', msgHtml('ok', '✓ Saved.') + ' Work order added.');
      S.wos.unshift(r.data);
      ['wo_summary', 'wo_due', 'wo_cost', 'wo_reporter'].forEach(function (id) { if ($(id)) $(id).value = ''; });
      ['wo_status', 'wo_priority', 'wo_property', 'wo_entity', 'wo_vendor', 'wo_project'].forEach(function (id) {
        if ($(id)) $(id).value = id === 'wo_status' ? 'open' : '';
      });
      renderAll();
    });
  }

  // ── delete + inline status ──────────────────────────────────────────────────────────────────
  function del(id) {
    if (!id) return;
    var w = find(id);
    if (!window.confirm('Delete "' + ((w && L.summaryOf(w)) || 'this work order') + '"? This removes it from your account.')) return;
    return api('DELETE', '/api/work-orders/' + encodeURIComponent(id)).then(function (r) {
      if (!r || !r.ok) { setHtml('wo-listmsg', msgHtml('err', errFor(r, 'deleted', id))); return; }
      S.wos = S.wos.filter(function (x) { return String(x.id) !== String(id); });
      if (String(S.editId) === String(id)) closeDrawer();
      renderAll();
      setHtml('wo-listmsg', msgHtml('ok', '✓ Deleted.'));
    });
  }

  function replaceRow(row) {
    for (var i = 0; i < S.wos.length; i++) { if (String(S.wos[i].id) === String(row.id)) { S.wos[i] = row; return; } }
  }

  function setStatus(id, value) {
    return api('PATCH', '/api/work-orders/' + encodeURIComponent(id), { status: value }).then(function (r) {
      if (!r || !r.ok || !r.data) {
        setHtml('wo-listmsg', msgHtml('err', errFor(r, 'saved', id)));
        renderRows();                                   // put the select back to the stored status
        return;
      }
      var open = String(S.editId) === String(id);
      var typed = open ? typedEdits() : null;         // read before the stored row changes (V1-1)
      replaceRow(r.data);
      renderAll();
      if (open) {
        // Redraw the drawer from the saved row so later saves diff against what the server holds,
        // then put back only what was typed and not saved yet (C-3). Status follows the save.
        renderEditForm();
        Object.keys(typed).forEach(function (k) {
          if (k === 'status') return;
          var el = $(EDIT_BOXES[k]); if (el) el.value = typed[k];
        });
        renderPapers('vendor_id' in typed ? (typed.vendor_id || null) : undefined);
        renderBills();
      }
      setHtml('wo-listmsg', msgHtml('ok', '✓ Status updated to ' + lbl('work_order_status', r.data.status) + '.'));
    });
  }

  // ── the edit drawer ─────────────────────────────────────────────────────────────────────────
  function field(label, inner, full, hint) {
    return '<div class="wo-field' + (full ? ' full' : '') + '"><span class="wo-lab">' + esc(label) + '</span>' + inner +
      (hint ? '<span class="wo-hint">' + esc(hint) + '</span>' : '') + '</div>';
  }

  function renderEditForm() {
    var w = find(S.editId); if (!w) return;
    var d = w.details || {};
    var title = $('wo-ed-title'); if (title) title.textContent = 'Edit: ' + (L.summaryOf(w) || 'work order');
    var vendorHint = S.vendors == null ? S.vendorsNote : '';
    var projectHint = S.projects == null ? S.projectsNote : '';
    setHtml('wo-ed-form',
      '<div class="section-label">THE JOB</div>' +
      '<div class="wo-grid">' +
      field('Summary *', '<input class="wo-in" id="ed_summary" value="' + esc(L.summaryOf(w)) + '">', true) +
      field('Property', '<select class="wo-in" id="ed_property">' + propOptions(w.property_id, '— unassigned —') + '</select>') +
      field('Owning company', '<select class="wo-in" id="ed_entity">' + entityOptions(w.entity_code, '— not company-specific —') + '</select>') +
      field('Status', '<select class="wo-in" id="ed_status">' + enumOptions('work_order_status', w.status || 'open', null) + '</select>') +
      field('Priority', '<select class="wo-in" id="ed_priority">' + enumOptions('work_order_priority', w.priority, '— not set —') + '</select>') +
      field('Due date', '<input class="wo-in" id="ed_due" type="date" value="' + esc(w.due ? String(w.due).slice(0, 10) : '') + '">') +
      field('Opened on', '<input class="wo-in" id="ed_opened" type="date" value="' + esc(w.opened ? String(w.opened).slice(0, 10) : '') + '">', false, 'Blank = the day it was entered.') +
      field('Vendor', '<select class="wo-in" id="ed_vendor"' + (S.vendors == null ? ' disabled' : '') + '>' + vendorOptions(w.vendor_id, '— no vendor yet —') + '</select>', false, vendorHint) +
      field('Vendor name (old free text)', '<input class="wo-in" id="ed_assigned" value="' + esc(w.assigned_to || '') + '">', false, 'Kept for jobs entered before vendor records.') +
      field('Renovation project', '<select class="wo-in" id="ed_project"' + (S.projects == null ? ' disabled' : '') + '>' + projectOptions(w.reno_project_id, '— not part of a project —') + '</select>', false, projectHint) +
      field('Est. cost ($)', '<input class="wo-in" id="ed_cost" inputmode="decimal" placeholder="0 = no charge · blank = unknown" value="' + esc(w.est_cost == null ? '' : w.est_cost) + '">') +
      field('Reported by', '<input class="wo-in" id="ed_reporter" value="' + esc(d.reported_by || '') + '">', true) +
      field('Notes', '<textarea class="wo-in" id="ed_notes" rows="3">' + esc(w.notes || '') + '</textarea>', true) +
      '</div>' +
      approvalNote(w) +
      '<button type="button" class="wo-save" id="wo-edit-save">Save changes</button> ' +
      '<button type="button" class="wo-ghost" data-close-drawer="1">Close</button>' +
      '<div class="wo-msg" id="wo-edit-msg"></div>');
    S.editDrawn = readEditForm();
  }

  function approvalNote(w) {
    var f = L.flags(w, S.knobs, now());
    if (!f.reasons.length) return '';
    return '<div class="small" style="margin-top:10px">' + f.reasons.map(function (r) {
      return '<span class="tag ' + (/approval/.test(r) ? 'b-yellow' : 'b-red') + '">' + esc(r) + '</span>';
    }).join(' ') + (f.needsOk ? '<div class="small muted" style="margin-top:4px">Over your approval line: give your OK before the vendor starts. Nothing is sent to the vendor unless you press Send under "Send to vendor".</div>' : '') + '</div>';
  }

  // form key -> drawer box id
  var EDIT_BOXES = {
    summary: 'ed_summary', property_id: 'ed_property', entity_code: 'ed_entity', status: 'ed_status',
    priority: 'ed_priority', due: 'ed_due', opened: 'ed_opened', assigned_to: 'ed_assigned',
    est_cost: 'ed_cost', reported_by: 'ed_reporter', notes: 'ed_notes', vendor_id: 'ed_vendor',
    reno_project_id: 'ed_project'
  };

  function readEditForm() {
    var f = {};
    Object.keys(EDIT_BOXES).forEach(function (k) {
      if (k === 'vendor_id' && S.vendors == null) return;            // a list we could not load is never "cleared"
      if (k === 'reno_project_id' && S.projects == null) return;
      f[k] = val(EDIT_BOXES[k]);
    });
    return f;
  }

  // The boxes whose value differs from what the drawer was drawn with: the user's own unsaved typing.
  function typedEdits() {
    var cur = readEditForm(), drawn = S.editDrawn || {}, out = {};
    Object.keys(cur).forEach(function (k) { if (cur[k] !== drawn[k]) out[k] = cur[k]; });
    return out;
  }

  function saveEdit() {
    var w = find(S.editId); if (!w) return;
    var b = L.buildPatch(w, readEditForm());
    if (b.errors.length) { setHtml('wo-edit-msg', msgHtml('err', b.errors.join(' ') + ' Nothing was saved.')); return; }
    if (!Object.keys(b.patch).length) { setHtml('wo-edit-msg', msgHtml('', 'Nothing changed, so nothing was sent.')); return; }
    var btn = $('wo-edit-save'); if (btn) btn.disabled = true;
    setHtml('wo-edit-msg', 'Saving…');
    var id = w.id;
    // details is one column the server also writes (the send history and its guards): re-read the job
    // first and send back only this edit's keys on top of what it holds now (RB-1). If the read fails,
    // the save goes on as before.
    var ready = !('details' in b.patch) ? Promise.resolve(b.patch)
      : api('GET', '/api/work-orders/' + encodeURIComponent(id)).then(function (g) {
        var fresh = g && g.ok && g.data && typeof g.data === 'object' && !Array.isArray(g.data) &&
          String(g.data.id) === String(id) ? g.data : null;
        if (!fresh) return b.patch;
        var p = {};
        Object.keys(b.patch).forEach(function (k) { p[k] = b.patch[k]; });
        p.details = L.rebaseDetails(w.details, b.patch.details, fresh.details);
        return p;
      }, function () { return b.patch; });
    return ready.then(function (patch) {
      return api('PATCH', '/api/work-orders/' + encodeURIComponent(id), patch);
    }).then(function (r) {
      if (btn) btn.disabled = false;
      if (!r || !r.ok || !r.data) { setHtml('wo-edit-msg', msgHtml('err', errFor(r, 'saved', id))); return; }
      replaceRow(r.data);
      renderAll();
      if (String(S.editId) === String(id)) {
        renderEditForm(); renderPapers(); renderBills();
        setHtml('wo-edit-msg', msgHtml('ok', '✓ Saved.'));
        if ('vendor_id' in b.patch) loadDispatch();      // a new vendor: what would be sent changes
      }
    });
  }

  function renderPapers(vendorId) {
    var w = find(S.editId); if (!w) return;
    var id = vendorId !== undefined ? vendorId : w.vendor_id;
    var h = '<div class="section-label">VENDOR PAPERWORK</div>';
    if (!id) h += '<div class="small muted">No vendor linked. Pick one above from your vendor records.</div>';
    else if (S.vendors == null) h += '<div class="small muted">' + esc(S.vendorsNote || 'Vendor records could not be loaded.') + '</div>';
    else {
      var v = L.findById(S.vendors, id);
      h += v ? '<div class="small"><b>' + esc(v.label || '(unnamed vendor)') + '</b> — ' + esc(L.vendorPapers(v)) + '</div>'
             : '<div class="small muted">This vendor record is not in your list, so its paperwork cannot be shown.</div>';
    }
    h += '<div style="margin-top:6px"><button class="xref" type="button" data-open="vendors-professionals">Vendors &amp; Professionals</button></div>';
    setHtml('wo-ed-papers', h);
  }

  // ── bills ───────────────────────────────────────────────────────────────────────────────────
  function loadBills() {
    var id = S.editId;
    S.bills = null; S.billsNote = 'Loading…'; renderBills();
    return api('GET', '/api/payables?work_order_id=' + encodeURIComponent(id)).then(function (r) {
      if (String(S.editId) !== String(id)) return;
      if (r && r.ok && Array.isArray(r.data)) { S.bills = r.data; S.billsNote = ''; }
      else {
        S.bills = null;
        S.billsNote = r && r.status === 404 ? 'Bills are not set up on this server yet.'
          : r && r.status === 403 ? 'Your account cannot read bills.'
          : r && r.status === 401 ? 'Your session expired. Sign in again to see the bills.'
          : 'The bills for this job could not be loaded. Reload to retry.';
      }
      renderBills();
    });
  }

  function renderBills() {
    var w = find(S.editId); var el = $('wo-ed-bills'); if (!el || !w) return;
    var h = '<div class="section-label">BILLS FOR THIS JOB</div>';
    if (S.bills == null) h += '<div class="small muted">' + esc(S.billsNote) + '</div>';
    else if (!S.bills.length) h += '<div class="small muted">No bill is linked to this job yet.</div>';
    else {
      h += S.bills.map(function (b) {
        var amt = money(b.amount);
        return '<div class="wo-li"><span class="grow">' + esc(b.item || '(no description)') + '</span>' +
          '<span>' + (amt ? esc(amt) : '<span class="muted" title="Not known yet, or not shared with your account">amount not shown</span>') + '</span>' +
          '<span class="muted">' + esc(b.due_date ? 'due ' + String(b.due_date).slice(0, 10) : 'no due date') + '</span>' +
          '<span class="tag ' + (b.status === 'paid' ? 'b-green' : b.status === 'void' ? '' : 'b-yellow') + '">' + esc(lbl('payable_status', b.status, 'Not paid yet')) + '</span></div>';
      }).join('');
    }
    if (w.status !== 'done') {
      h += '<div class="small muted" style="margin-top:8px">When the job is marked Done, you can create its bill here.</div>';
    } else if (S.bills != null && !S.billFormOpen && S.bills.some(function (b) { return b && b.status !== 'void'; })) {
      // A bill already exists: the form is put away so a second click never posts a duplicate (C-5).
      h += '<div class="small muted" style="margin-top:8px">This job already has a bill. ' +
        '<button type="button" class="wo-ghost" data-bill-another="1">Add another bill</button></div>';
    } else if (S.bills != null) {
      var dft = L.billDraft(w);
      h += '<div class="wo-grid" style="margin-top:10px">' +
        field('Bill for *', '<input class="wo-in" id="bill_item" value="' + esc(dft.item) + '">', true) +
        field('Amount ($)', '<input class="wo-in" id="bill_amount" inputmode="decimal" placeholder="blank = not known yet" value="' + esc(dft.amount) + '">') +
        field('Due date', '<input class="wo-in" id="bill_due" type="date" value="">') +
        '</div>' +
        '<button type="button" class="wo-save" id="wo-bill-save">Create bill</button>' +
        '<div class="small muted" style="margin-top:6px">Records the bill as not paid yet, linked to this job, its vendor and its property. No money moves from here.</div>';
    }
    h += '<div class="wo-msg" id="wo-bill-msg"></div>' +
      '<div><button class="xref" type="button" data-open="vendors-payables">Vendors &amp; Payables</button></div>';
    el.innerHTML = h;
  }

  function createBill() {
    var w = find(S.editId); if (!w) return;
    var b = L.buildBill(w, { item: val('bill_item'), amount: val('bill_amount'), due_date: val('bill_due') });
    if (b.errors.length) { setHtml('wo-bill-msg', msgHtml('err', b.errors.join(' ') + ' Nothing was saved.')); return; }
    var btn = $('wo-bill-save'); if (btn) btn.disabled = true;
    setHtml('wo-bill-msg', 'Saving…');
    var id = w.id;
    return api('POST', '/api/payables', b.payload).then(function (r) {
      if (btn) btn.disabled = false;
      if (String(S.editId) !== String(id)) return;
      if (!r || !r.ok || !r.data) { setHtml('wo-bill-msg', msgHtml('err', L.errText(r, 'saved'))); return; }
      if (S.bills) S.bills.unshift(r.data);
      S.billFormOpen = false;
      renderBills();
      setHtml('wo-bill-msg', msgHtml('ok', '✓ Bill saved as not paid yet.') + ' Nothing was paid.');
    });
  }

  // ── send to vendor (W5-06b) ─────────────────────────────────────────────────────────────────
  // Every word about a send comes from the server's answer. The destination is only ever the
  // masked form the server sends back; there is no box to type a phone or an email into.
  var CHANNELS = ['sms', 'email'];
  var CHANNEL_WORDS = { sms: 'Text', email: 'Email' };
  var NOTE_MAX = 300;
  function cap(s) { s = String(s == null ? '' : s); return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function stop(s) { s = cap(s); return s && !/[.!?]$/.test(s) ? s + '.' : s; }
  function detailOf(r) {
    var d = r && r.data;
    if (d && typeof d.detail === 'string') return d.detail;
    if (d && d.detail && typeof d.detail === 'object' && typeof d.detail.message === 'string') return d.detail.message;
    if (d && Array.isArray(d.detail)) {
      return d.detail.map(function (x) { return x && x.msg ? String(x.msg).replace(/^Value error, /, '') : ''; })
        .filter(Boolean).join('; ');
    }
    return '';
  }
  // A route the server does not have answers FastAPI's bare 404 'Not Found' (or a 405): this server
  // is older than the send button, which is not the same as "this job is gone".
  function notOnServer(r) {
    return !!r && (r.status === 405 || (r.status === 404 && (!detailOf(r) || detailOf(r) === 'Not Found')));
  }

  function loadDispatch() {
    var w = find(S.editId);
    var keep = S.disp && String(S.disp.id) === String(S.editId) ? S.disp : null;
    var vid = w && w.vendor_id != null ? String(w.vendor_id) : null;
    // the last send's words and its Send again belong to the vendor they were about: a new vendor starts clean (RC-2)
    var same = !!keep && keep.vendor === vid;
    S.disp = { id: S.editId, vendor: vid, state: w && w.vendor_id ? 'loading' : 'no_vendor', preview: null, status: 0, detail: '',
      note: keep ? keep.note : '', confirm: null, busy: false, msg: same ? keep.msg : '', again: same ? keep.again : null };
    renderDispatch();
    if (!w || !w.vendor_id) return Promise.resolve();
    var id = String(w.id);
    return api('GET', '/api/work-orders/' + encodeURIComponent(id) + '/dispatch/preview').then(function (r) {
      if (!S.disp || String(S.editId) !== id || String(S.disp.id) !== id) return;
      S.disp.status = r ? r.status : 0;
      S.disp.detail = detailOf(r);
      if (r && r.ok && r.data && typeof r.data === 'object') { S.disp.state = 'ok'; S.disp.preview = r.data; }
      else S.disp.state = notOnServer(r) ? 'not_on_server' : 'error';
      renderDispatch();
    });
  }

  function previewError(D) {
    if (D.state === 'not_on_server') return 'Sending a job to its vendor is not on this server yet. Nothing can be sent from here.';
    if (D.status === 401) return 'Your session expired. Sign in again to send this job to its vendor.';
    if (D.status === 403) return stop(D.detail || 'Your account cannot send this job to its vendor');
    if (D.status === 404) return stop(D.detail || 'This job is not in your reach any more');
    if (D.status === 503) return stop(D.detail || 'Sending to vendors needs a database update that has not been made yet');
    if (D.status === 0) return 'The service did not answer, so what would be sent could not be shown. Try again in a moment.';
    return stop(D.detail || 'What would be sent could not be loaded (code ' + D.status + ')') + ' Reload to retry.';
  }

  function channelLine(c, st) {
    st = st || {};
    var name = CHANNEL_WORDS[c] || c;
    // "no address on file" only when that is the reason: a phone on file without the vendor's
    // agreement to texts is not a missing address (RC-3); the reason beside it says what is missing
    var noAddr = !st.reason || /\bno (phone|email|address)\b[^.]*\bon file\b/i.test(String(st.reason));
    var to = st.to ? '<b>' + esc(st.to) + '</b>' : (noAddr ? '<span class="muted">no address on file</span>' : '');
    return '<div class="wo-li" data-disp-channel="' + esc(c) + '"><span style="min-width:44px">' + esc(name) + '</span>' +
      '<span class="grow">' + to + '</span>' +
      (st.available ? '<span class="tag b-green">Can send</span>'
        : '<span class="tag b-yellow">Cannot send</span><span class="muted">' + esc(stop(st.reason || 'not available')) + '</span>') + '</div>';
  }

  function historyHtml(w) {
    var list = ((w && w.details && Array.isArray(w.details.dispatches)) ? w.details.dispatches : [])
      .filter(function (d) { return d && typeof d === 'object'; });
    if (!list.length) return '';
    return '<div class="small muted" style="margin-top:8px">Sent before: ' + list.slice(-3).reverse().map(function (d) {
      return esc((CHANNEL_WORDS[d.channel] || 'Message') + ' ' + (d.at ? String(d.at).slice(0, 16).replace('T', ' ') : '') +
        (d.to_masked ? ' to ' + d.to_masked : '') + (d.redirected ? ' (to the test number)' : ''));
    }).join(' · ') + '</div>';
  }

  function renderDispatch() {
    var el = $('wo-ed-dispatch'); if (!el) return;
    var w = find(S.editId), D = S.disp;
    var h = '<div class="section-label">SEND TO VENDOR</div>';
    if (!w || !D) { el.innerHTML = h; return; }
    if (D.state === 'no_vendor' || !w.vendor_id) {
      h += '<div class="small muted">No vendor is saved on this job. Pick one above and save, then you can send the job to that vendor here.</div>';
      el.innerHTML = h; return;
    }
    if (D.state === 'loading') h += '<div class="small muted">Loading what would be sent…</div>';
    else if (D.state !== 'ok') h += '<div class="small muted">' + esc(previewError(D)) + '</div>';
    else {
      var P = D.preview || {}, chans = P.channels || {};
      h += '<div class="small muted">Uses the vendor saved on this job' + (P.vendor && P.vendor.name ? ' (<b>' + esc(P.vendor.name) + '</b>)' : '') +
        '. The phone or email comes from the vendor record; it is shown here masked.</div>';
      h += '<div class="wo-lab" style="margin-top:8px">The message</div>' +
        '<div class="small" style="white-space:pre-wrap;border:1px solid var(--line);border-radius:6px;padding:8px 10px">' + esc(P.message || '') + '</div>';
      h += '<div style="margin-top:8px">' + CHANNELS.map(function (c) { return channelLine(c, chans[c]); }).join('') + '</div>';
      if (P.can_send !== true) {
        var why = stop(P.reason || 'Sending is not possible right now');
        var off = P.switches && P.switches.wo_dispatch_enabled === false;
        h += '<div class="small" style="margin-top:8px"><span class="tag b-yellow">' + esc(off ? 'Switched off' : 'Cannot send') + '</span> ' + esc(why) +
          (off ? ' Nothing is sent from here until the owner turns it on.' : '') + '</div>' +
          '<button type="button" class="wo-save" id="wo-disp-blocked" disabled title="' + esc(why) + '">Send to vendor</button>';
      } else if (D.confirm) {
        var cs = chans[D.confirm.channel] || {};
        h += '<div class="small" style="margin-top:10px"><b>' + esc((D.confirm.resend ? 'Send again' : 'Send') + ' this job by ' +
          (CHANNEL_WORDS[D.confirm.channel] || D.confirm.channel).toLowerCase() + ' to ' + (cs.to || 'the vendor on file') + '?') + '</b>' +
          (D.note ? '<div class="muted">With your note: ' + esc(D.note) + '</div>' : '') + '</div>' +
          '<button type="button" class="wo-save" data-disp-yes="1"' + (D.busy ? ' disabled' : '') + '>' + (D.busy ? 'Sending…' : 'Yes, send it') + '</button> ' +
          '<button type="button" class="wo-ghost" data-disp-cancel="1"' + (D.busy ? ' disabled' : '') + '>Cancel</button>';
      } else {
        h += '<div class="wo-field full" style="margin-top:8px"><span class="wo-lab">Note to add (optional, up to ' + NOTE_MAX + ' characters)</span>' +
          '<textarea class="wo-in" id="wo-disp-note" rows="2" maxlength="' + NOTE_MAX + '">' + esc(D.note) + '</textarea></div>' +
          CHANNELS.filter(function (c) { return chans[c] && chans[c].available === true; }).map(function (c) {
            return '<button type="button" class="wo-save" data-disp-send="' + esc(c) + '">Send by ' + esc((CHANNEL_WORDS[c] || c).toLowerCase()) + '</button> ';
          }).join('') +
          (D.again ? '<button type="button" class="wo-ghost" data-disp-again="' + esc(D.again) + '">Send again</button>' : '') +
          '<div class="small muted" style="margin-top:6px">You confirm before anything goes out.</div>';
      }
    }
    h += historyHtml(w);
    h += '<div class="wo-msg" id="wo-disp-msg">' + (D.msg || '') + '</div>';
    el.innerHTML = h;
  }

  function readNote() {
    var el = $('wo-disp-note');
    if (el && S.disp) S.disp.note = String(el.value == null ? '' : el.value);
  }

  function askSend(channel, resend) {
    var D = S.disp; if (!D || D.state !== 'ok' || D.busy) return;
    readNote();
    var note = D.note.trim();
    if (note.length > NOTE_MAX) {
      D.msg = msgHtml('err', 'The note is ' + note.length + ' characters; ' + NOTE_MAX + ' at most. Nothing was sent.');
      renderDispatch(); return;
    }
    D.confirm = { channel: channel, resend: !!resend };
    D.msg = '';
    renderDispatch();
  }

  // the job the server sent back after a send (its status may have moved to Waiting on vendor):
  // the list and the drawer follow it, and what was typed in the drawer and not saved stays (as setStatus)
  function adoptRow(row) {
    if (!row || !row.id || !find(row.id)) return;
    var open = String(S.editId) === String(row.id);
    var typed = open ? typedEdits() : null;
    replaceRow(row);
    renderAll();
    if (!open) return;
    renderEditForm();
    Object.keys(typed).forEach(function (k) {
      if (k === 'status') return;
      var el = $(EDIT_BOXES[k]); if (el) el.value = typed[k];
    });
    renderPapers('vendor_id' in typed ? (typed.vendor_id || null) : undefined);
  }

  // Which 409s Send again (resend:true) can get past. Only the server's own "on purpose" refusals:
  // sent in the last 10 minutes, an unclear last try, a text already gone under the last number
  // ("use Send again"), and an email already sent (the server moves the job past that email's key).
  // Only the route's own double-press answer ("already being sent; nothing new was sent") is in
  // flight. Any other "being sent" wording (the mailer's "being sent right now, so it was not sent
  // again") is a stale held key: the server marks the channel unclear, so Send again gets past it
  // (NEW-1). Anything else (opted out, texting not set up, a phone no longer registered) is refused
  // again on every resend. A machine flag from the server wins.
  function resendKind(r, detail) {
    var d = r && r.data && r.data.detail;
    if (d && typeof d === 'object' && !Array.isArray(d) && typeof d.resendable === 'boolean') return d.resendable ? 'again' : 'no';
    var t = String(detail || '');
    if (/already being sent; nothing new was sent/i.test(t)) return 'in_flight';
    if (/being sent|last 10 minutes|may have gone through|use send again|already sent/i.test(t)) return 'again';
    return 'no';
  }

  function sendResult(r, channel) {
    var st = r ? r.status : 0, detail = detailOf(r);
    if (r && r.ok && st === 202) {
      var d = r.data || {};
      var text = d.status === 'redirected' ? 'Sent to the test number instead.' : 'Sent to ' + (d.to || 'the vendor') + '.';
      if (d.recorded === false) text += ' The job\'s history could not be saved, so check before sending again.';
      return { msg: msgHtml('ok', '✓ ' + text), again: null, sent: true };
    }
    if (st === 409) {
      var kind = resendKind(r, detail);
      if (kind === 'again') {
        return { msg: msgHtml('err', stop(detail || 'This was already sent')) + ' Use Send again only if it still needs to go.', again: channel };
      }
      // a refusal Send again cannot get past (the vendor opted out, texting is not set up, ...): no button (RC-1)
      return { msg: msgHtml('err', stop(detail || 'Refused (code 409)') + (kind === 'in_flight' ? '' : ' Nothing was sent.')), again: null };
    }
    if (st === 502) {
      if (/may or may not/i.test(detail)) return { msg: msgHtml('err', stop(detail)), again: channel };
      return { msg: msgHtml('err', 'Not sent. ' + stop(detail || 'the message could not be sent')), again: null };
    }
    if (st === 422 || st === 429 || st === 503) return { msg: msgHtml('err', stop(detail || 'Refused (code ' + st + ')') + ' Nothing was sent.'), again: null };
    if (notOnServer(r)) return { msg: msgHtml('err', 'Sending a job to its vendor is not on this server yet. Nothing was sent.'), again: null };
    if (st === 401) return { msg: msgHtml('err', 'Your session expired, so nothing was sent. Sign in again, then retry.'), again: null };
    if (st === 403 || st === 404) return { msg: msgHtml('err', stop(detail || (st === 403 ? 'Your account cannot send this job' : 'This job is not in your reach any more')) + ' Nothing was sent.'), again: null };
    if (st === 0) return { msg: msgHtml('err', 'The service did not answer, so it is not known whether the message went out. Check the job\'s history before sending again.'), again: null };
    return { msg: msgHtml('err', stop(detail || 'The server refused it (code ' + st + ')') + ' Nothing was recorded as sent.'), again: null };
  }

  function doSend() {
    var D = S.disp, w = find(S.editId);
    if (!D || !D.confirm || D.busy || !w) return Promise.resolve();
    var id = String(w.id), channel = D.confirm.channel;
    var note = D.note.trim();
    var body = { channel: channel, note: note ? note.slice(0, NOTE_MAX) : null, resend: !!D.confirm.resend };
    D.busy = true; D.msg = 'Sending…'; renderDispatch();
    return api('POST', '/api/work-orders/' + encodeURIComponent(id) + '/dispatch', body).then(function (r) {
      var out = sendResult(r, channel);
      var row = out.sent && r.data && r.data.work_order && String(r.data.work_order.id) === id ? r.data.work_order : null;
      if (!S.disp || String(S.editId) !== id) {
        // the drawer moved on, but the listed job must still follow what the server recorded, or a
        // later Save would send an old copy of its details back (RB-1)
        if (row) adoptRow(row); else return refreshRow(id);
        return;
      }
      S.disp.busy = false; S.disp.confirm = null;
      S.disp.msg = out.msg; S.disp.again = out.again;
      if (out.sent) {
        S.disp.note = '';
        if (row) { adoptRow(row); return loadDispatch(); }
        return refreshRow(id).then(loadDispatch);
      }
      renderDispatch();
      // a refusal or an unclear answer may still have moved the job's send record (its counter, an
      // unclear mark): read the job again so the drawer and a later Save hold what the server holds
      return refreshRow(id);
    });
  }

  // Read one job again from the server and adopt it (keeping what was typed in the drawer).
  function refreshRow(id) {
    return api('GET', '/api/work-orders/' + encodeURIComponent(id)).then(function (g) {
      var fresh = g && g.ok && g.data && typeof g.data === 'object' && !Array.isArray(g.data) &&
        String(g.data.id) === String(id) ? g.data : null;
      if (!fresh) return;
      adoptRow(fresh);
      if (String(S.editId) === String(id) && S.disp) renderDispatch();
    });
  }

  // ── photos and documents ────────────────────────────────────────────────────────────────────
  function loadDocs() {
    var id = S.editId;
    if (!authed() || !window.flDocuments) { S.docs = { state: 'signed_out', docs: [] }; renderDocs(); return Promise.resolve(); }
    S.docs = { state: 'loading', docs: [] }; renderDocs();
    return Promise.resolve(flDocuments.list({ target: 'work_order:' + id })).catch(function () {
      return { ok: false, status: 0, data: null };
    }).then(function (r) {
      if (String(S.editId) !== String(id)) return;
      S.docs = L.docsView(r, find(id)); renderDocs();
    });
  }

  function renderDocs(msg) {
    var el = $('wo-ed-docs'); if (!el) return;
    var st = (S.docs && S.docs.state) || 'loading';
    var h = '<div class="section-label">PHOTOS &amp; DOCUMENTS</div>';
    if (st === 'loading') h += '<div class="small muted">Loading…</div>';
    else if (st === 'signed_out') h += '<div class="small muted">Sign in to see and attach this job\'s photos and documents.</div>';
    else if (st === 'error') h += '<div class="small err">The documents for this job could not be loaded. Reload to retry.</div>';
    else if (st === 'gone') h += '<div class="small muted">This job is no longer in your reach, so its photos and documents cannot be shown. Reload the list to see your current jobs.</div>';
    else if (st === 'hidden_via_property') {
      h += '<div class="small muted">You can see this job because you can see its property. Photos and documents on a job are shown only to ' +
        'the person who entered it and to people given its company, so none are shown to you here. ' +
        'Ask the owner of this account if you need them.</div>';
    } else {
      if (st === 'empty') h += '<div class="small muted">No photos or documents on this job yet.</div>';
      else {
        h += S.docs.docs.map(function (d) {
          return '<div class="wo-li"><span class="muted">' + esc(lbl('document_kind', d.kind, 'Document')) + '</span>' +
            '<span class="grow">' + esc(d.name || '(unnamed file)') + '</span>' +
            '<span class="muted">' + esc(d.uploaded_at ? String(d.uploaded_at).slice(0, 10) : '') + '</span>' +
            '<button type="button" class="wo-edit" data-doc-open="' + esc(d.id) + '">Open</button></div>';
        }).join('');
      }
      h += '<div style="margin-top:8px"><span class="wo-lab">Attach photos or documents (stored in Document Navigator and linked to this job)</span>' +
        '<input type="file" id="wo-doc-file" multiple style="font-size:12px"></div>';
    }
    h += '<div class="wo-msg" id="wo-doc-msg">' + (msg || '') + '</div>';
    el.innerHTML = h;
  }

  function uploadDocs(files) {
    var w = find(S.editId); if (!w || !window.flDocuments) return Promise.resolve();
    var list = Array.prototype.slice.call(files || []).filter(Boolean);
    if (!list.length) return Promise.resolve();
    setHtml('wo-doc-msg', 'Uploading…');
    var id = String(w.id), results = [];
    var chain = Promise.resolve();
    list.forEach(function (f) {
      chain = chain.then(function () {
        var meta = { kind: 'maintenance', notes: 'via maintenance' };
        if (w.entity_code) meta.entity_code = w.entity_code;
        return Promise.resolve(flDocuments.upload(f, meta)).then(function (up) {
          if (!up || !up.ok || !up.data || !up.data.id) {
            results.push({ name: f.name, ok: false, text: 'not stored — ' + L.errText(up, 'stored') });
            return;
          }
          return Promise.resolve(flDocuments.link(up.data.id, 'work_order', id)).then(function (lk) {
            if (lk && lk.ok) results.push({ name: f.name, ok: true });
            else results.push({ name: f.name, ok: false, text: 'stored in Document Navigator but not attached to this job — ' + L.errText(lk, 'attached') });
          });
        }).catch(function () { results.push({ name: f.name, ok: false, text: 'not stored — the upload did not finish.' }); });
      });
    });
    return chain.then(function () {
      var okN = results.filter(function (r) { return r.ok; }).length;
      var bad = results.filter(function (r) { return !r.ok; });
      var msg = okN ? msgHtml('ok', '✓ ' + okN + ' file' + (okN === 1 ? '' : 's') + ' attached.') : '';
      if (bad.length) msg += (msg ? ' ' : '') + bad.map(function (b) { return msgHtml('err', b.name + ': ' + b.text); }).join(' ');
      if (String(S.editId) !== id) return;
      return loadDocs().then(function () { setHtml('wo-doc-msg', msg); });
    });
  }

  function openDoc(docId, btn) {
    if (!window.flDocuments || !docId) return Promise.resolve();
    if (btn) btn.disabled = true;
    return Promise.resolve(flDocuments.downloadUrl(docId)).then(function (r) {
      if (btn) btn.disabled = false;
      var url = r && r.ok && r.data && r.data.url;
      var safe = false;
      try { safe = !!url && new URL(url).protocol === 'https:'; } catch (e) { safe = false; }
      if (safe) { window.open(url, '_blank', 'noopener'); return; }
      setHtml('wo-doc-msg', msgHtml('err', r && r.status === 404 ? 'That file is no longer available to you.' : 'The file could not be opened. Try again in a moment.'));
    });
  }

  /* W6-INT RB-1: the edit drawer is marked a modal dialog (index.html: role=dialog, aria-modal=true), so it acts as one,
     the same small contract as shared/fl-tile-settings.js (tile pages do not load the board's fl-dialog.js): the opener
     is kept; every other child of <body> is inert while it is open (only the nodes set here are lifted); focus goes to
     its heading; Tab wraps inside; on close focus goes back to the opener, or to that job's Edit button found again
     after a redraw, or to the work-order list when the job is gone. The tester's "Report an issue" button and card
     (#fl-report-btn, #fl-report-modal) and anything marked data-fl-dialog-keep are never made inert; while the card is
     open it owns Escape and Tab. */
  var dlg = { open: false, ret: null, retId: null, covered: [] };
  function dlgKept(n) { return n.id === 'fl-report-btn' || n.id === 'fl-report-modal' || n.hasAttribute('data-fl-dialog-keep'); }
  function dlgReportOpen() { var m = $('fl-report-modal'); return !!(m && m.classList && m.classList.contains('open')); }
  function dlgFocusables(root) {
    var all = root.querySelectorAll('button, a, input, select, textarea, [tabindex]'), out = [];
    for (var i = 0; i < all.length; i++) {
      var n = all[i], ok = !n.disabled && !(n.tagName === 'INPUT' && String(n.type).toLowerCase() === 'hidden') &&
        !(n.tagName === 'A' && !n.hasAttribute('href')) && n.getAttribute('tabindex') !== '-1';
      for (var p = n; ok && p && p !== root; p = p.parentNode) { if (p.nodeType !== 1) break; if (p.hasAttribute('hidden') || (p.style && p.style.display === 'none')) ok = false; }
      if (ok) out.push(n);
    }
    return out;
  }
  function dlgOpen(d, id) {
    if (!dlg.open) {
      dlg.open = true; dlg.ret = document.activeElement; dlg.covered = [];
      var kids = document.body.children;
      for (var i = 0; i < kids.length; i++) {
        var n = kids[i];
        if (n === d || n.tagName === 'SCRIPT' || n.hasAttribute('inert') || dlgKept(n)) continue;
        n.setAttribute('inert', ''); dlg.covered.push(n);
      }
    }
    dlg.retId = String(id);
    var t = $('wo-ed-title');
    if (t) { if (!t.hasAttribute('tabindex')) t.setAttribute('tabindex', '-1'); try { t.focus(); } catch (e) {} }
  }
  function dlgUsable(el) {
    if (!el || !el.focus || !document.body.contains(el)) return false;
    for (var p = el; p && p.nodeType === 1; p = p.parentNode) if (p.hasAttribute('hidden') || p.hasAttribute('inert')) return false;
    return true;
  }
  function dlgClose() {
    if (!dlg.open) return;
    dlg.open = false;
    dlg.covered.forEach(function (n) { n.removeAttribute('inert'); }); dlg.covered = [];
    var r = dlg.ret, id = dlg.retId; dlg.ret = null; dlg.retId = null;
    if (id && !find(id)) r = null;   // the job was deleted: its row (still drawn for a moment) is about to go
    else if (!dlgUsable(r)) {   // the list was redrawn (a save, a status change): that job's Edit button, matched by value
      r = null;
      var eds = document.querySelectorAll('[data-edit]');
      for (var i = 0; i < eds.length && !r; i++) if (eds[i].getAttribute('data-edit') === id) r = eds[i];
    }
    if (!dlgUsable(r)) {   // the job is gone (deleted): the work-order list itself
      var rows = $('wo-rows'); r = rows && rows.closest ? rows.closest('.card') : null;
      if (r && !r.hasAttribute('tabindex')) r.setAttribute('tabindex', '-1');
    }
    if (dlgUsable(r)) { try { r.focus(); } catch (e) {} }
  }

  function openDrawer(id) {
    if (!find(id)) return;
    S.editId = String(id); S.bills = null; S.billFormOpen = false; S.docs = null; S.disp = null;
    var d = $('wo-drawer'); if (d) d.hidden = false;
    renderEditForm(); renderPapers();
    if (d) { try { dlgOpen(d, id); } catch (e) {} }   // the dialog part never stands in the way of the drawer
    return Promise.all([loadBills(), loadDocs(), loadDispatch()]);
  }
  function closeDrawer() {
    S.editId = null; S.disp = null;
    var d = $('wo-drawer'); if (d) d.hidden = true;
    try { dlgClose(); } catch (e) {}
  }

  // ── events (delegated; data-* only) ─────────────────────────────────────────────────────────
  document.addEventListener('click', function (ev) {
    var t = ev.target && ev.target.closest ? ev.target : null;
    if (!t) return;
    var b;
    if ((b = t.closest('[data-open]'))) { ev.preventDefault(); flOpen(b.getAttribute('data-open')); return; }
    if ((b = t.closest('[data-edit]'))) { ev.preventDefault(); openDrawer(b.getAttribute('data-edit')); return; }
    if ((b = t.closest('[data-del]'))) { ev.preventDefault(); del(b.getAttribute('data-del')); return; }
    if ((b = t.closest('[data-close-drawer]'))) { ev.preventDefault(); closeDrawer(); return; }
    if ((b = t.closest('[data-doc-open]'))) { ev.preventDefault(); openDoc(b.getAttribute('data-doc-open'), b); return; }
    if (t.closest('#wo-edit-save')) { ev.preventDefault(); saveEdit(); return; }
    if (t.closest('#wo-bill-save')) { ev.preventDefault(); createBill(); return; }
    if (t.closest('[data-bill-another]')) { ev.preventDefault(); S.billFormOpen = true; renderBills(); return; }
    if ((b = t.closest('[data-disp-send]'))) { ev.preventDefault(); askSend(b.getAttribute('data-disp-send'), false); return; }
    if ((b = t.closest('[data-disp-again]'))) { ev.preventDefault(); askSend(b.getAttribute('data-disp-again'), true); return; }
    if (t.closest('[data-disp-yes]')) { ev.preventDefault(); doSend(); return; }
    if (t.closest('[data-disp-cancel]')) { ev.preventDefault(); if (S.disp && !S.disp.busy) { S.disp.confirm = null; S.disp.msg = msgHtml('', 'Not sent.'); renderDispatch(); } return; }
  });

  document.addEventListener('change', function (ev) {
    var s = ev.target; if (!s || !s.matches) return;
    if (s.matches('.wo-statussel')) { setStatus(s.getAttribute('data-status-id'), s.value); return; }
    if (s.matches('#ed_vendor')) { renderPapers(s.value || null); return; }
    if (s.matches('#wo-doc-file')) { uploadDocs(s.files); return; }
    if (s.matches('#wo-disp-note')) { readNote(); return; }
  });

  // Whether the report card was open is read on the way down (capture), before fl-auth.js's own Escape shuts it, so one
  // Escape closes only what is on top (W6-INT RB-1).
  var reportAtKey = false;
  document.addEventListener('keydown', function () { reportAtKey = dlgReportOpen(); }, true);
  document.addEventListener('keydown', function (ev) {
    if (!S.editId) return;
    if (reportAtKey || dlgReportOpen()) return;
    if (ev.key === 'Escape') { closeDrawer(); return; }
    var d = $('wo-drawer');
    if (ev.key !== 'Tab' || !dlg.open || !d) return;
    var list = dlgFocusables(d); if (!list.length) return;
    var a = document.activeElement, first = list[0], last = list[list.length - 1], inside = !!a && d.contains(a);
    if (!inside && a && a !== document.body) { var k = a; while (k && k.parentNode !== document.body) k = k.parentNode; if (k && dlgKept(k)) return; }
    if (ev.shiftKey) { if (!inside || a === first || list.indexOf(a) < 0) { ev.preventDefault(); last.focus(); } }
    else if (!inside || a === last || list.indexOf(a) < 0) { ev.preventDefault(); first.focus(); }
  });

  // ── start ───────────────────────────────────────────────────────────────────────────────────
  function load() {
    var none = Promise.resolve({ ok: false, status: 0, data: null });
    return Promise.all([
      api('GET', '/api/work-orders'),
      window.flProperties ? Promise.resolve(flProperties.list()).catch(function () { return null; }) : Promise.resolve([]),
      window.flEntities ? Promise.resolve(flEntities.list()).catch(function () { return null; }) : Promise.resolve([]),
      window.flRecords && flRecords.listX ? Promise.resolve(flRecords.listX('vendor')).catch(function () { return { ok: false, status: 0 }; }) : none,
      api('GET', '/api/reno-projects')
    ]).then(function (out) {
      var r = out[0];
      if (!r || !r.ok) {
        S.listState = 'error';
        if (!authed() || (r && r.status === 401)) { showAuth(); return; }
        var ld = $('wo-loading'); if (ld) ld.style.display = 'none';
        setHtml('wo-rows', '<tr><td colspan="7" class="small err">' + (r && r.status === 403
          ? 'Your account is not allowed to see work orders. Ask the owner of this account for access.'
          : 'Could not load work orders — reload to retry.') + '</td></tr>');
        return;
      }
      S.wos = Array.isArray(r.data) ? r.data : [];
      S.props = out[1] || []; S.entities = out[2] || [];
      var v = out[3];
      if (v && v.ok && Array.isArray(v.data)) { S.vendors = v.data; S.vendorsNote = ''; }
      else { S.vendors = null; S.vendorsNote = v && v.status === 403 ? 'Your account cannot read vendor records, so the vendor cannot be changed here.' : 'The vendor list could not be loaded, so the vendor cannot be changed right now.'; }
      var p = out[4];
      if (p && p.ok && Array.isArray(p.data)) { S.projects = p.data; S.projectsNote = ''; }
      else { S.projects = null; S.projectsNote = p && p.status === 404 ? 'Renovation projects are not set up on this server yet.' : p && p.status === 403 ? 'Your account cannot read renovation projects.' : 'Renovation projects could not be loaded, so the project cannot be changed right now.'; }
      S.listState = 'ok';
      fillCreateSelects();
      renderAll();
    });
  }

  function start() {
    var sb = $('wo-savebtn'); if (sb) sb.addEventListener('click', save);
    renderRules();
    if (!authed()) { showAuth(); return Promise.resolve(); }
    $('wo-auth').style.display = 'none'; $('wo-live').style.display = '';
    return load().catch(function () {
      S.listState = 'error';
      if (!authed()) showAuth();
      else {
        var ld = $('wo-loading'); if (ld) ld.style.display = 'none';
        setHtml('wo-rows', '<tr><td colspan="7" class="small err">Could not load work orders — reload to retry.</td></tr>');
      }
    });
  }

  window.FLMaint = {
    // Rules line always; rows and counts only once the list has loaded. The open drawer keeps what is typed.
    setKnobs: function (k) { S.knobs = k || null; renderAll(); },
    state: S,
    ready: start(),
    openDrawer: openDrawer, closeDrawer: closeDrawer, saveEdit: saveEdit, createBill: createBill,
    uploadDocs: uploadDocs, loadDispatch: loadDispatch, sendToVendor: doSend
  };
})();
