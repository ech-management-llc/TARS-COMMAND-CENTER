/* ════════════════════════════════════════════════════════════════
   fl-api-reno.js — renovation projects (Build & Renovate) on the FL API.

   Rides the one authed seam in shared/fl-api.js (flApi.callX: token, refresh and one 401 retry
   live there; nothing here touches a token). Load it AFTER fl-api.js. It lives beside the tile
   (not in shared/) so the service worker's precache list, a wave-shared file, is untouched; the
   layers/ path is cached stale-while-revalidate like the page itself. Every call is
   status-carrying — resolves to { ok, status, data } and never throws — so the screen can
   tell "signed out" (0), "not allowed" (403), "not found" (404), "database update missing"
   (503) and "server error" apart.

     flReno.list(propertyId?)          GET    /api/reno-projects[?property_id=]
     flReno.get(id)                    GET    /api/reno-projects/{id}
     flReno.create(body)               POST   /api/reno-projects
     flReno.update(id, patch)          PATCH  /api/reno-projects/{id}
     flReno.del(id)                    DELETE /api/reno-projects/{id}
     flReno.rollup(id)                 GET    /api/reno-projects/{id}/rollup   (estimate vs actual)
     flReno.jobs(id)                   GET    /api/work-orders?reno_project_id={id}
     flReno.addJob(body)               POST   /api/work-orders
     flReno.photos(project)            GET    /api/documents?kind=site_photo   (this project's)
     flReno.uploadPhoto(file, project) POST   /api/documents (+ a link to the project's property)

   Plus the pure helpers the screen and its tests share (no DOM, no network):
     lineEstTotal, estimateFor, estimateEntry, seedPlan, cleanLines, money, photoTag.
   Money honesty: an unknown figure is null and prints as "—", never $0; a withheld actual
   (amounts_visible false) is the caller's to word, never shown as $0.
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  var MAX_MONEY = 999999999999.99;

  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  // the known estimates of a project's lines, summed; null when no line carries one
  function lineEstTotal(lines) {
    var known = (Array.isArray(lines) ? lines : []).filter(function (l) { return l && isNum(l.est); });
    if (!known.length) return null;
    return Math.round(known.reduce(function (s, l) { return s + l.est; }, 0) * 100) / 100;
  }

  function linesOf(project) {
    var d = project && project.details;
    return d && Array.isArray(d.lines) ? d.lines : [];
  }

  // what the project's estimate is, and from what: the line items when any is estimated, else
  // the budget; null when neither is known (nothing is sent for an unknown estimate)
  function estimateFor(project) {
    var t = lineEstTotal(linesOf(project));
    if (t !== null) return { total: t, basis: 'line items' };
    if (project && isNum(project.budget)) return { total: project.budget, basis: 'project budget' };
    return { total: null, basis: null };
  }

  // the shared reno-estimate entry (FLState 'reno_estimates') for one real project: one entry per
  // project (re-sending replaces it), carrying the project's id so a reader can go back to it
  function estimateEntry(project, propertyLabel) {
    var e = estimateFor(project);
    if (!project || !project.id || !(e.total > 0)) return null;
    return {
      id: 'reno-' + project.id, total: Math.round(e.total), basis: e.basis,
      label: String(project.name || 'Renovation project'),
      property: String(propertyLabel || ''), reno_project_id: String(project.id)
    };
  }

  // "Seed line items": one work order per budget line that has no job yet (a job seeded earlier
  // carries the line's id in details.reno_line_id, so seeding twice adds nothing twice). The
  // estimate rides as est_cost; an unestimated line gets no est_cost (unknown, never 0). Opens a
  // job — no money moves.
  function seedPlan(project, jobs) {
    if (!project || !project.id) return [];
    var seeded = {};
    (Array.isArray(jobs) ? jobs : []).forEach(function (j) {
      var lid = j && j.details && j.details.reno_line_id;
      if (lid) seeded[lid] = true;
    });
    return linesOf(project).filter(function (l) {
      return l && l.id && String(l.label || '').trim() && !seeded[l.id];
    }).map(function (l) {
      var w = { reno_project_id: String(project.id), status: 'open',
                details: { summary: String(l.label).trim(), source: 'reno_seed', reno_line_id: String(l.id) } };
      if (project.property_id) w.property_id = project.property_id;
      if (project.entity_code) w.entity_code = project.entity_code;
      if (isNum(l.est)) w.est_cost = l.est;
      return w;
    });
  }

  function parseMoney(raw) {
    var s = String(raw == null ? '' : raw).replace(/[$,\s]/g, '');
    if (s === '') return { value: null };
    var n = Number(s);
    if (!isFinite(n) || n < 0 || n > MAX_MONEY) return { error: true };
    return { value: Math.round(n * 100) / 100 };
  }

  // editor rows -> the API's details.lines. Rows: {id?, label, est (text), actual (text)?}.
  // A wholly blank row is dropped; a row with a figure but no label, or a figure that is not a
  // non-negative amount, is an error the screen shows (nothing is guessed). Existing ids are
  // kept (jobs seeded from a line are tied to it by id). `actual` is the hand-entered actual for
  // a line no bill covers (blank = none); a row without the `actual` key sends no actual at all.
  function cleanLines(rows) {
    var out = [], errors = [];
    (Array.isArray(rows) ? rows : []).forEach(function (r, i) {
      r = r || {};
      var label = String(r.label || '').trim();
      var est = parseMoney(r.est);
      var act = r.actual === undefined ? null : parseMoney(r.actual);
      var blankAct = !act || (act.value === null && !act.error);
      if (!label && est.value === null && !est.error && blankAct) return;   // blank row
      if (!label) { errors.push('Line ' + (i + 1) + ' needs a name.'); return; }
      if (label.length > 200) { errors.push('Line ' + (i + 1) + ' name is too long (200 characters at most).'); return; }
      if (est.error) { errors.push('Line ' + (i + 1) + ': the estimate must be an amount of 0 or more.'); return; }
      if (act && act.error) { errors.push('Line ' + (i + 1) + ': the actual must be an amount of 0 or more.'); return; }
      var line = { label: label, est: est.value };
      if (r.id) line.id = String(r.id);
      if (act) line.actual_override = act.value;
      out.push(line);
    });
    return { lines: out, errors: errors };
  }

  function money(n) {
    if (!isNum(n)) return '—';
    return (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
  }

  // the tag a project's photos carry in their document notes (how the photo list finds them)
  function photoTag(project) { return 'Build & Renovate project ' + String((project && project.id) || ''); }

  // ── API (status-carrying, through flApi.callX) ────────────────────────────────────────────
  function cx(method, path, body) {
    var a = root.flApi;
    if (!a || !a.callX) return Promise.resolve({ ok: false, status: 0, data: null });
    return a.callX(method, path, body);
  }
  function enc(v) { return encodeURIComponent(String(v)); }

  var api = {
    list: function (propertyId) {
      return cx('GET', '/api/reno-projects' + (propertyId ? '?property_id=' + enc(propertyId) : ''));
    },
    get: function (id) { return cx('GET', '/api/reno-projects/' + enc(id)); },
    create: function (body) { return cx('POST', '/api/reno-projects', body); },
    update: function (id, patch) { return cx('PATCH', '/api/reno-projects/' + enc(id), patch); },
    del: function (id) { return cx('DELETE', '/api/reno-projects/' + enc(id)); },
    rollup: function (id) { return cx('GET', '/api/reno-projects/' + enc(id) + '/rollup'); },
    jobs: function (id) { return cx('GET', '/api/work-orders?reno_project_id=' + enc(id)); },
    addJob: function (body) { return cx('POST', '/api/work-orders', body); },
    photos: function (project) {
      var d = root.flDocuments;
      if (!d || !d.list) return Promise.resolve({ ok: false, status: 0, data: null });
      var tag = photoTag(project);
      return d.list({ kind: 'site_photo' }).then(function (r) {
        if (!r || !r.ok || !Array.isArray(r.data)) return r || { ok: false, status: 0, data: null };
        return { ok: true, status: r.status, data: r.data.filter(function (doc) {
          return doc && String(doc.notes || '').indexOf(tag) >= 0; }) };
      });
    },
    // file the photo in Document Navigator (kind site_photo) and, when the project has a
    // property, link it there too, so the property file shows it. {ok, status, linked}
    uploadPhoto: function (file, project) {
      var d = root.flDocuments;
      if (!d || !d.upload) return Promise.resolve({ ok: false, status: 0, linked: false });
      var meta = { kind: 'site_photo', notes: photoTag(project) };
      if (project && project.entity_code) meta.entity_code = project.entity_code;
      return d.upload(file, meta).then(function (r) {
        if (!r || !r.ok) return { ok: false, status: (r && r.status) || 0, linked: false };
        var id = r.data && r.data.id;
        if (!id || !project || !project.property_id || !d.link) return { ok: true, status: r.status, linked: false };
        return d.link(id, 'property', project.property_id).then(function (l) {
          return { ok: true, status: r.status, linked: !!(l && l.ok) };
        });
      });
    }
  };

  var flReno = {
    list: api.list, get: api.get, create: api.create, update: api.update, del: api.del,
    rollup: api.rollup, jobs: api.jobs, addJob: api.addJob, photos: api.photos,
    uploadPhoto: api.uploadPhoto,
    lineEstTotal: lineEstTotal, estimateFor: estimateFor, estimateEntry: estimateEntry,
    seedPlan: seedPlan, cleanLines: cleanLines, parseMoney: parseMoney, money: money,
    photoTag: photoTag, MAX_MONEY: MAX_MONEY
  };
  if (root && !root.flReno) root.flReno = flReno;
  if (typeof module !== 'undefined' && module.exports) module.exports = flReno;
})(typeof window !== 'undefined' ? window : this);
