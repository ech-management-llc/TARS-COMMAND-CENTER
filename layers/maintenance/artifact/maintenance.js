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
   Vendor dispatch (text/email) is NOT built here: it is a later, switched-off step (W5-06).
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
  function flOpen(id) {
    try {
      if (window.parent && window.parent !== window) {
        var o = window.location && window.location.origin;
        window.parent.postMessage({ type: 'tcc:open-layer', layer: id }, (o && o !== 'null') ? o : '*');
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
    }).join(' ') + (f.needsOk ? '<div class="small muted" style="margin-top:4px">Over your approval line: give your OK before the vendor starts. Nothing is sent to the vendor from this screen.</div>' : '') + '</div>';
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
    return api('PATCH', '/api/work-orders/' + encodeURIComponent(id), b.patch).then(function (r) {
      if (btn) btn.disabled = false;
      if (!r || !r.ok || !r.data) { setHtml('wo-edit-msg', msgHtml('err', errFor(r, 'saved', id))); return; }
      replaceRow(r.data);
      renderAll();
      if (String(S.editId) === String(id)) {
        renderEditForm(); renderPapers(); renderBills();
        setHtml('wo-edit-msg', msgHtml('ok', '✓ Saved.'));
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

  function openDrawer(id) {
    if (!find(id)) return;
    S.editId = String(id); S.bills = null; S.billFormOpen = false; S.docs = null;
    var d = $('wo-drawer'); if (d) d.hidden = false;
    renderEditForm(); renderPapers();
    return Promise.all([loadBills(), loadDocs()]);
  }
  function closeDrawer() {
    S.editId = null;
    var d = $('wo-drawer'); if (d) d.hidden = true;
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
  });

  document.addEventListener('change', function (ev) {
    var s = ev.target; if (!s || !s.matches) return;
    if (s.matches('.wo-statussel')) { setStatus(s.getAttribute('data-status-id'), s.value); return; }
    if (s.matches('#ed_vendor')) { renderPapers(s.value || null); return; }
    if (s.matches('#wo-doc-file')) { uploadDocs(s.files); return; }
  });

  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && S.editId) closeDrawer(); });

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
    uploadDocs: uploadDocs
  };
})();
