/* construction.js — the Construction Files screen (W2-34).
 *
 * One store, many surfaces: a file uploaded here can be ATTACHED to a property, a deal or a work
 * order (POST /api/documents/{id}/links) and then shows on that record's linked-documents strip.
 * The server decides everything — who may see a file (cost papers are principal-only), who may
 * attach or unlink (both sides authorized), who may delete (uploader or admin). This screen only
 * asks and says plainly what the answer was.
 *
 *   flConstructionFiles.start(document)   wires the page (index.html calls it)
 *
 * Record pickers read the existing list routes: GET /api/properties, /api/deals, /api/work-orders.
 * The company picker reads GET /api/entities (active companies only). All text reaches the page
 * through textContent; nothing is built from markup.
 */
(function () {
  if (window.flConstructionFiles) return;

  var TYPES = {
    property: { path: '/api/properties', one: 'property', many: 'properties' },
    deal: { path: '/api/deals', one: 'deal', many: 'deals' },
    work_order: { path: '/api/work-orders', one: 'work order', many: 'work orders' },
  };

  var CF_EMPTY = 'No construction files yet. Upload blueprints, drawings, renderings, or permits.';

  function authed() { return !!(window.flApi && flApi.authed && flApi.authed()); }
  function LD() { return window.flLinkedDocs; }

  // ── record lists (one request per type per page load; a failed load is not kept) ──
  var recordCache = {};
  function loadRecords(type) {
    if (!TYPES[type]) return Promise.resolve({ ok: false, status: 400, rows: [] });
    if (recordCache[type]) return recordCache[type];
    var p = (authed() ? flApi.callX('GET', TYPES[type].path)
      : Promise.resolve({ ok: false, status: 0, data: null })).then(function (r) {
      var out = { ok: !!(r && r.ok && Array.isArray(r.data)), status: r ? r.status : 0,
                  rows: (r && r.ok && Array.isArray(r.data)) ? r.data : [] };
      if (!out.ok) delete recordCache[type];
      return out;
    }, function () { delete recordCache[type]; return { ok: false, status: 0, rows: [] }; });
    recordCache[type] = p;
    return p;
  }

  // A record's label in plain words. Work orders name their property when the property list is known.
  function recordLabel(type, r, props) {
    if (!r) return '';
    if (type === 'property') {
      return String(r.address || 'Property without an address')
        + (r.entity_code ? ' · ' + r.entity_code : '');
    }
    if (type === 'deal') {
      return String(r.address || 'Deal without an address') + (r.stage ? ' · ' + r.stage : '');
    }
    if (type === 'work_order') {
      var sum = (r.details && typeof r.details.summary === 'string' && r.details.summary)
        || 'Work order';
      var where = '';
      if (r.property_id && props) {
        for (var i = 0; i < props.length; i++) {
          if (String(props[i].id) === String(r.property_id)) { where = props[i].address || ''; break; }
        }
      }
      return String(sum) + (where ? ' · ' + where : '') + (r.status ? ' · ' + r.status : '');
    }
    return String(r.id || '');
  }

  function clearSelect(sel, firstValue, firstText) {
    sel.textContent = '';
    var o = sel.ownerDocument.createElement('option');
    o.setAttribute('value', firstValue);
    o.textContent = firstText;
    sel.appendChild(o);
    sel.value = firstValue;
  }
  function addOption(sel, value, text) {
    var o = sel.ownerDocument.createElement('option');
    o.setAttribute('value', String(value));
    o.textContent = String(text);
    sel.appendChild(o);
  }

  // Fill a record picker for `type`; resolves to the plain-words problem, or '' when the list loaded.
  async function fillRecordPicker(sel, type) {
    clearSelect(sel, '', 'Loading…');
    sel.disabled = true;
    var res = await loadRecords(type);
    var props = null;
    if (type === 'work_order') { var pr = await loadRecords('property'); props = pr.rows; }
    clearSelect(sel, '', 'Choose…');
    sel.disabled = false;
    if (!res.ok) {
      return res.status === 403 ? "You don't have access to any " + TYPES[type].many + ' yet.'
        : res.status === 0 && !authed() ? 'Sign in to pick a ' + TYPES[type].one + '.'
        : 'Your ' + TYPES[type].many + ' could not be loaded just now. Try again later.';
    }
    res.rows.forEach(function (r) {
      if (r && r.id) addOption(sel, r.id, recordLabel(type, r, props));
    });
    return res.rows.length ? '' : 'You have no ' + TYPES[type].many + ' yet.';
  }

  // ── company picker (GET /api/entities, active only, no sample placeholder) ──
  var entities = null;   // [{code,name}] once loaded
  async function loadEntities() {
    if (!authed() || !(window.flEntities && flEntities.listX)) {
      return { ok: false, status: 0, rows: [] };
    }
    var r;
    try { r = await flEntities.listX(); } catch (e) { r = null; }
    if (r && r.ok && Array.isArray(r.data)) {
      entities = r.data.filter(function (e) { return e && e.code && e.active !== false; })
        .map(function (e) { return { code: String(e.code), name: e.name ? String(e.name) : '' }; });
      return { ok: true, status: r.status, rows: entities };
    }
    return { ok: false, status: r ? r.status : 0, rows: [] };
  }
  function fillEntitySelect(sel, rows, first) {
    var keep = sel.value;
    clearSelect(sel, first[0][0], first[0][1]);
    for (var i = 1; i < first.length; i++) addOption(sel, first[i][0], first[i][1]);
    rows.forEach(function (e) { addOption(sel, e.code, e.code + (e.name ? ' · ' + e.name : '')); });
    if (keep && sel.querySelector('option[value="' + String(keep).replace(/["\\]/g, '') + '"]')) {
      sel.value = keep;
    }
  }

  // ── the Details panel of one file: notes, where it is attached, attach / unlink ──
  function renderDetails(doc, box, ctx) {
    var d = box.ownerDocument;
    function div(cls, text) { var e = d.createElement('div'); if (cls) e.className = cls;
                              if (text != null) e.textContent = text; return e; }
    function btn(text, cls) { var b = d.createElement('button'); b.setAttribute('type', 'button');
                              b.className = 'fl-ldoc-btn' + (cls ? ' ' + cls : '');
                              b.textContent = text; return b; }
    var facts = [LD().kindLabel(doc.kind)];
    if (doc.content_type) facts.push(doc.content_type);
    var sz = LD().fmtSize(doc.size_bytes); if (sz) facts.push(sz);
    var day = LD().fmtDate(doc.uploaded_at); if (day) facts.push('uploaded ' + day);
    box.appendChild(div('cf-sub', 'About this file'));
    box.appendChild(div('cf-notes', facts.join(' · ')));
    if (doc.notes) box.appendChild(div('cf-notes', 'Notes: ' + doc.notes));

    box.appendChild(div('cf-sub', 'Attached to'));
    var linksBox = div('cf-links', 'Loading…');
    box.appendChild(linksBox);
    var msg = div('cf-msg');
    msg.setAttribute('role', 'status');

    async function showLinks() {
      linksBox.textContent = 'Loading…';
      var r;
      try { r = await flDocuments.listLinks(doc.id); } catch (e) { r = { ok: false, status: 0 }; }
      linksBox.textContent = '';
      if (!(r && r.ok && Array.isArray(r.data))) {
        linksBox.textContent = r && r.status === 404 ? 'This file is no longer available to you.'
          : 'Where this file is attached could not be loaded just now.';
        return;
      }
      var links = r.data.filter(function (l) { return l && TYPES[l.target_type]; });
      var other = r.data.length - links.length;
      if (!links.length) {
        linksBox.textContent = other
          ? 'Attached to ' + other + ' other record' + (other === 1 ? '' : 's')
            + ' (a company, lease or admin record), shown on those screens.'
          : 'Not attached to any property, deal or work order yet.';
        return;
      }
      // labels from the record lists (only the types present are loaded)
      var lists = {};
      var types = {};
      links.forEach(function (l) { types[l.target_type] = true; });
      if (types.work_order) types.property = true;
      for (var t in types) { lists[t] = await loadRecords(t); }
      links.forEach(function (l) {
        var rows = (lists[l.target_type] && lists[l.target_type].rows) || [];
        var rec = null;
        for (var i = 0; i < rows.length; i++) {
          if (String(rows[i].id) === String(l.target_id)) { rec = rows[i]; break; }
        }
        var props = lists.property ? lists.property.rows : null;
        var label = rec ? recordLabel(l.target_type, rec, props)
          : 'A ' + TYPES[l.target_type].one + ' not in your list';
        var line = div('cf-link-row');
        var kind = d.createElement('span'); kind.className = 'fl-ldoc-kind';
        kind.textContent = TYPES[l.target_type].one;
        var name = d.createElement('span'); name.textContent = label;
        var un = btn('Unlink');
        un.addEventListener('click', async function () {
          un.disabled = true; un.textContent = 'Unlinking…';
          var u;
          try { u = await flDocuments.unlink(doc.id, l.id); } catch (e) { u = { ok: false, status: 0 }; }
          if (u && u.ok) { msg.className = 'cf-msg ok'; msg.textContent = 'Taken off ' + label + '.';
                           showLinks(); return; }
          un.disabled = false; un.textContent = 'Unlink';
          msg.className = 'cf-msg err';
          msg.textContent = u && u.status === 403
            ? 'Only the person who attached it, the uploader, an admin, or someone who can edit '
              + 'that record can take it off.'
            : u && u.status === 404 ? 'That attachment is already gone.'
            : 'It was not taken off (error ' + ((u && u.status) || '?') + ').';
        });
        line.appendChild(kind); line.appendChild(name); line.appendChild(un);
        linksBox.appendChild(line);
      });
      if (other) {
        linksBox.appendChild(div('cf-note', 'Also attached to ' + other + ' other record'
          + (other === 1 ? '' : 's') + ' (a company, lease or admin record).'));
      }
    }

    // attach control
    box.appendChild(div('cf-sub', 'Attach to another record'));
    var bar = div('cf-bar');
    var typeSel = d.createElement('select'); typeSel.className = 'cf-in';
    typeSel.setAttribute('aria-label', 'Record type');
    clearSelect(typeSel, '', 'Choose a type…');
    addOption(typeSel, 'property', 'A property');
    addOption(typeSel, 'deal', 'A deal');
    addOption(typeSel, 'work_order', 'A work order');
    var recSel = d.createElement('select'); recSel.className = 'cf-in';
    recSel.setAttribute('aria-label', 'Record');
    clearSelect(recSel, '', 'Choose…');
    recSel.disabled = true;
    var go = btn('Attach', 'fl-ldoc-primary');
    typeSel.addEventListener('change', async function () {
      msg.textContent = '';
      if (!typeSel.value) { clearSelect(recSel, '', 'Choose…'); recSel.disabled = true; return; }
      var problem = await fillRecordPicker(recSel, typeSel.value);
      if (problem) { msg.className = 'cf-msg err'; msg.textContent = problem; }
    });
    go.addEventListener('click', async function () {
      var type = typeSel.value, id = recSel.value;
      if (!type || !id) { msg.className = 'cf-msg err';
                          msg.textContent = 'Choose a record to attach this file to.'; return; }
      go.disabled = true; go.textContent = 'Attaching…';
      var r;
      try { r = await flDocuments.link(doc.id, type, id); } catch (e) { r = { ok: false, status: 0 }; }
      go.disabled = false; go.textContent = 'Attach';
      var s = r && r.status;
      if (r && r.ok) {
        msg.className = 'cf-msg ok'; msg.textContent = 'Attached. It now shows on that '
          + TYPES[type].one + ' too.';
        showLinks(); return;
      }
      msg.className = 'cf-msg err';
      msg.textContent = s === 409 ? 'This file is already attached to that ' + TYPES[type].one + '.'
        : s === 403 ? 'You can see that ' + TYPES[type].one + ' but cannot change it, so the file '
                      + 'was not attached.'
        : s === 404 ? 'That ' + TYPES[type].one + ' or this file is no longer available to you.'
        : s === 422 ? (LD().detailText(r) || 'That attachment was not accepted.')
        : s === 503 ? 'Attaching files needs a database update that has not been applied yet.'
        : s === 0 ? 'Could not reach Foundation Layer. Nothing was attached.'
        : 'Not attached (error ' + (s || '?') + ').';
    });
    bar.appendChild(typeSel); bar.appendChild(recSel); bar.appendChild(go);
    box.appendChild(bar);
    box.appendChild(msg);
    showLinks();
  }

  // The shared component this screen needs (an older cached copy of fl-linked-docs.js lacks it).
  function componentReady() {
    var ld = LD();
    return !!(ld && typeof ld.mountCategory === 'function' && Array.isArray(ld.CONSTRUCTION_KINDS)
              && typeof ld.groupDocs === 'function');
  }

  function start(doc) {
    var $ = function (id) { return doc.getElementById(id); };
    var listEl = $('cf-list'), msg = $('cf-msg');
    if (!componentReady()) {
      listEl.textContent = 'This screen was just updated. Reload the page to finish loading it.';
      return { view: null };
    }
    var me = null;
    var filters = { tier: '', entity: '' };
    var activeTarget = null;   // the "Attached to" record the list is narrowed to, if any

    // Edit: a guess for display; the server decides. PATCH needs the file seen directly (genesis,
    // the uploader, or a grant on the file's company), so the owner gets Edit on someone else's file
    // only when its company is one /api/me lists for them. A file listed only through the record
    // it is attached to (?target=) has no Edit; with no entity_codes (an older server) neither (CT3).
    function mayEdit(d) {
      if (!me || !d) return false;
      if (me.is_genesis) return true;
      if (d.created_by && me.user_id && String(d.created_by) === String(me.user_id)) return true;
      if (me.role !== 'owner' || !d.entity_code || !Array.isArray(me.entity_codes)) return false;
      return me.entity_codes.map(String).indexOf(String(d.entity_code)) >= 0;
    }
    // Delete: the server allows only genesis or the person who uploaded the file.
    function mayDelete(d) {
      if (!me) return false;
      if (me.is_genesis) return true;
      return !!(d && d.created_by && me.user_id && String(d.created_by) === String(me.user_id));
    }
    function passes(d) {
      if (filters.tier === 'cost' && !LD().isCost(d.kind)) return false;
      if (filters.tier === 'crew' && LD().isCost(d.kind)) return false;
      if (filters.entity === '-' && d.entity_code) return false;
      if (filters.entity && filters.entity !== '-' && String(d.entity_code || '') !== filters.entity) {
        return false;
      }
      return true;
    }

    var view = LD().mountCategory(listEl, {
      category: 'construction',
      emptyText: CF_EMPTY,
      groupBy: 'kind',
      kindOrder: LD().CONSTRUCTION_KINDS,
      filter: passes,
      filteredEmptyText: 'No construction files match these filters.',
      forbiddenText: "You don't have access to construction files on this account.",
      canDelete: mayDelete,
      canEdit: mayEdit,
      mayEditDirect: mayEdit,
      editKinds: LD().CONSTRUCTION_KINDS,
      entities: function () { return entities; },
      renderDetails: renderDetails,
    });

    if (window.flMe && flMe.read && authed()) {
      flMe.read().then(function (r) {
        if (r && r.ok && r.data) { me = r.data; view.set({ meId: me.user_id }); }
      }, function () {});
    }

    // company pickers
    var note = $('cf-entity-note');
    loadEntities().then(function (res) {
      fillEntitySelect($('cf-entity'), res.rows, [['', 'No company']]);
      fillEntitySelect($('cf-f-entity'), res.rows, [['', 'Every company'], ['-', 'No company']]);
      if (!authed()) note.textContent = 'Sign in to pick one of your companies.';
      else if (!res.ok && res.status === 403) note.textContent = "You don't have access to any companies yet.";
      else if (!res.ok) note.textContent = 'Your companies could not be loaded just now. You can still upload without one.';
      else if (!res.rows.length) note.textContent = 'No companies yet. Add one in the Entities tile.';
      else note.textContent = '';
    });

    // filters
    $('cf-f-tier').addEventListener('change', function () {
      filters.tier = $('cf-f-tier').value; view.rerender();
    });
    $('cf-f-entity').addEventListener('change', function () {
      filters.entity = $('cf-f-entity').value; view.rerender();
    });
    var fType = $('cf-f-type'), fTarget = $('cf-f-target'), fNote = $('cf-filter-note');
    function narrow(target, emptyText) {
      activeTarget = target;
      view.update({ target: target, emptyText: emptyText });
    }
    fType.addEventListener('change', async function () {
      fNote.textContent = '';
      // a new record type empties the record picker, so the list stops being narrowed to the
      // old record (otherwise it would show one property's files under "A deal / Choose…")
      if (activeTarget) narrow(null, CF_EMPTY);
      if (!fType.value) {
        $('cf-f-target-wrap').hidden = true;
        return;
      }
      $('cf-f-target-wrap').hidden = false;
      var problem = await fillRecordPicker(fTarget, fType.value);
      if (problem) fNote.textContent = problem;
    });
    fTarget.addEventListener('change', function () {
      var t = fType.value, id = fTarget.value;
      if (!t || !id) { narrow(null, CF_EMPTY); return; }
      narrow(t + ':' + id, 'No construction files are attached to that ' + TYPES[t].one + ' yet.');
    });

    // upload attach picker
    var aType = $('cf-attach-type'), aId = $('cf-attach-id');
    aType.addEventListener('change', async function () {
      msg.className = 'cf-msg'; msg.textContent = '';
      if (!aType.value) { $('cf-attach-wrap').hidden = true; return; }
      $('cf-attach-wrap').hidden = false;
      var problem = await fillRecordPicker(aId, aType.value);
      if (problem) { msg.className = 'cf-msg err'; msg.textContent = problem; }
    });

    var btn = $('cf-upload');
    btn.addEventListener('click', async function () {
      var input = $('cf-file');
      var f = input.files && input.files[0];
      if (!f) { msg.className = 'cf-msg err'; msg.textContent = 'Choose a file first.'; return; }
      if (!authed()) { msg.className = 'cf-msg err'; msg.textContent = 'Sign in to upload.'; return; }
      var attachType = aType.value, attachId = aId.value;
      if (attachType && !attachId) {
        msg.className = 'cf-msg err';
        msg.textContent = 'Choose which ' + TYPES[attachType].one + ' to attach it to, or pick '
          + '"Nothing yet".';
        return;
      }
      var meta = { kind: $('cf-kind').value, notes: 'via Construction Files' };
      var entity = $('cf-entity').value;
      if (entity) meta.entity_code = entity;
      btn.disabled = true; msg.className = 'cf-msg'; msg.textContent = 'Uploading…';
      try {
        var up = await flDocuments.upload(f, meta);
        if (up && up.ok && up.data && up.data.id) {
          var done = 'Uploaded.';
          if (attachType) {
            var lk = await flDocuments.link(up.data.id, attachType, attachId);
            if (lk && lk.ok) {
              done = 'Uploaded and attached to that ' + TYPES[attachType].one + '.';
            } else {
              msg.className = 'cf-msg err';
              msg.textContent = 'Uploaded, but it could not be attached to that '
                + TYPES[attachType].one + (lk && lk.status === 403
                  ? ' (you can see it but cannot change it).'
                  : ' (error ' + ((lk && lk.status) || '?') + '). Use Details on the file to try again.');
              input.value = '';
              view.reload();
              return;
            }
          }
          msg.className = 'cf-msg ok'; msg.textContent = done;
          input.value = '';
          view.reload();
        } else if (up && up.status === 403) {
          msg.className = 'cf-msg err';
          msg.textContent = 'That document type needs financial clearance. Ask the account owner.';
        } else if (up && up.status === 413) {
          msg.className = 'cf-msg err';
          msg.textContent = 'That file is too large. The limit is 25 MB.';
        } else {
          msg.className = 'cf-msg err';
          msg.textContent = 'Upload failed (error ' + ((up && up.status) || '?') + ').';
        }
      } catch (e) {
        msg.className = 'cf-msg err'; msg.textContent = 'Upload failed.';
      } finally {
        btn.disabled = false;
      }
    });
    return { view: view };
  }

  window.flConstructionFiles = { start: start, recordLabel: recordLabel,
                                 _reset: function () { recordCache = {}; entities = null; } };
})();
