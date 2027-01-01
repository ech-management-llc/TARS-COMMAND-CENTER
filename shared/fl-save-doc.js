/* fl-save-doc.js: "Save to Administration" for a screen that used to only print or download.

   flSaveDoc.save({title, document_type, body, entity_code?, target_type?, target_id?}, {button, note})
     POST /api/documents/written. The server makes the PDF, puts it in its folder, ties it to the record it is
     about and answers {id, name, kind, folder}. Resolves to {ok, status, data}; never throws. The button is off
     while it saves and the note says where the file went, or why nothing was saved. Nothing is sent to anyone.
   flSaveDoc.cell(v)          a value made safe for one table cell or line
   flSaveDoc.table(head, rows) markdown table lines; money columns (from the 2nd on) line up on the right */
(function (root) {
  'use strict';
  function cell(v) { return String(v === null || v === undefined ? '' : v).replace(/[|*`\s]+/g, ' ').trim(); }
  function table(head, rows) {
    function line(r) { return '| ' + r.map(cell).join(' | ') + ' |'; }
    return [line(head), '|' + head.map(function () { return '---|'; }).join('')].concat(rows.map(line)).join('\n');
  }
  function why(r) {
    var d = r.data && typeof r.data.detail === 'string' ? r.data.detail : '';
    if (!r.status) return 'no answer from the server. Sign in again or retry.';
    if (r.status === 401) return 'your session expired. Sign in again, then retry.';
    if (r.status === 405 || (r.status === 404 && (!d || d === 'Not Found'))) return 'the server does not have this yet.';
    return d || 'the server refused it. Try again in a moment.';
  }
  function save(doc, ui) {
    ui = ui || {};
    function say(t) { if (ui.note) ui.note.textContent = t; }
    if (ui.button && ui.button.disabled) return Promise.resolve({ ok: false, status: 0, data: null });
    if (!root.flApi || typeof root.flApi.callX !== 'function') { say('Sign in to save to Administration.'); return Promise.resolve({ ok: false, status: 0, data: null }); }
    if (ui.button) ui.button.disabled = true;
    say('Saving to Administration…');
    var p;
    try { p = Promise.resolve(root.flApi.callX('POST', '/api/documents/written', doc)); } catch (e) { p = Promise.resolve(null); }
    return p.then(function (r) { return r; }, function () { return null; }).then(function (r) {
      r = r || { ok: false, status: 0, data: null };
      if (ui.button) ui.button.disabled = false;
      say(r.ok ? 'Saved to Administration, in the ' + ((r.data && r.data.folder) || 'Reports and letters') + ' folder, as ' + ((r.data && r.data.name) || doc.title) + '.'
        : 'Not saved: ' + why(r));
      return r;
    });
  }
  root.flSaveDoc = { save: save, cell: cell, table: table };
})(typeof window !== 'undefined' ? window : globalThis);
