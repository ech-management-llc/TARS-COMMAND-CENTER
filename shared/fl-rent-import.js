/* shared/fl-rent-import.js — the rent-export import screen's logic that needs no browser (W5-12).
   Loaded by layers/rent-roll/artifact/import.html as a plain script (window.FLRentImport) and by
   tests/w5_12_rent_import.test.js.

   What lives here: the plain words for each row of a preview (what the import would do to a door),
   the summary sentence, the result sentence, and the words for every refusal the two import calls
   can give (POST /api/rent-import/preview and /commit). The page reads the file in the browser and
   sends it as JSON text; nothing here touches the network or the page, and every value that
   reaches HTML goes through esc(). */
(function (root) {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  function money(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    if (!isFinite(n)) return null;
    var cents = Math.round(n * 100) % 100 !== 0;
    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 });
  }

  var SAME = 'already in your records';

  /* The words for one preview row. Plain text (escape it before it reaches HTML). */
  function actionWords(row) {
    row = row || {};
    var steps = Array.isArray(row.steps) ? row.steps : [];
    var who = row.tenant ? String(row.tenant) : 'the renter';
    var pay = steps.indexOf('post_payment') >= 0;
    var payWords = 'a payment to record' + (row.amount != null && money(row.amount) ? ' (' + money(row.amount) + (row.paid_on ? ' on ' + row.paid_on : '') + ')' : '');
    var w;
    switch (row.action) {
      case 'create_unit':
        w = steps.indexOf('create_lease') >= 0 ? 'new door, and a new lease for ' + who : 'new door';
        break;
      case 'create_lease': w = 'new lease for ' + who; break;
      case 'match': case 'vacant_ok': case 'already_imported': w = SAME; break;
      case 'skip_not_your_property': return 'not one of your properties: left alone';
      case 'conflict': return 'a different renter is on this lease: check it by hand';
      case 'skip_no_start': w = (steps.indexOf('create_unit') >= 0 ? 'new door; ' : '') + 'the export has no start date'; break;
      case 'post_payment': return payWords;
      case 'skip_not_settled': return 'the payment has not settled yet: left out';
      case 'skip_no_unit': return 'no door with this name on the property: import the rent roll first';
      case 'skip_no_lease': return 'no lease on this door covers the payment date: left out';
      case 'error':
        if (row.reason === 'view-only access to this property') return 'you can only view this property, so the import cannot change it';
        return 'this row has a problem' + (row.reason ? ': ' + row.reason : '');
      default: return 'left as it is';
    }
    if (pay) w += ', and ' + payWords;
    return w;
  }

  var FIELD_WORDS = { rent_amount: 'rent', ends_on: 'lease end', balance: 'balance' };

  /* "rent is $1,200 in your records and $1,250 in the export". Reported only: never written. */
  function differenceWords(d) {
    if (!d) return '';
    var name = FIELD_WORDS[d.field] || String(d.field);
    var fmt = function (v) {
      if (v === null || v === undefined) return 'not set';
      return d.field === 'ends_on' ? String(v) : (money(v) || String(v));
    };
    return name + ' is ' + fmt(d.fl) + ' in your records and ' + fmt(d.export) + ' in the export';
  }

  function summaryText(p) {
    if (!p || !p.summary) return '';
    var s = p.summary, parts = [];
    var adds = [];
    if (s.units_to_create) adds.push(plural(s.units_to_create, 'new door'));
    if (s.leases_to_create) adds.push(plural(s.leases_to_create, 'new lease') + ' (with ' + plural(s.occupants_to_create, 'new renter') + ')');
    if (s.payments_to_post) adds.push(plural(s.payments_to_post, 'payment') + ' to record');
    parts.push('This file has ' + plural(p.rows_total || 0, 'row') + '.');
    parts.push(adds.length ? 'Importing it would add ' + adds.join(', ') + '.' : 'Importing it would add nothing new.');
    // matched and already_imported are separate rows; a matched row's paid-column payment that is
    // already recorded is counted apart (paid_column_already_imported), never as a second row
    var same = (s.matched || 0) + (s.already_imported || 0);
    if (same) parts.push(plural(same, 'row') + (same === 1 ? ' is' : ' are') + ' already in your records.');
    var paidSame = s.paid_column_already_imported || 0;
    if (paidSame) parts.push(plural(paidSame, 'payment') + ' from the rent paid column ' + (paidSame === 1 ? 'is' : 'are') + ' already recorded for this month.');
    if (s.skipped_not_your_property) parts.push(plural(s.skipped_not_your_property, 'row') + (s.skipped_not_your_property === 1 ? ' is' : ' are') + ' not one of your properties and will be left alone.');
    if (s.conflicts) parts.push(plural(s.conflicts, 'row') + ' need' + (s.conflicts === 1 ? 's' : '') + ' a check by hand.');
    if (s.with_differences) parts.push(plural(s.with_differences, 'row') + ' differ' + (s.with_differences === 1 ? 's' : '') + ' from your records; the import does not change them.');
    if (p.rows_error) parts.push(plural(p.rows_error, 'row') + ' ha' + (p.rows_error === 1 ? 's a problem' : 've problems') + '.');
    if (p.halted) parts.push(haltWords());
    return parts.join(' ');
  }

  function haltWords() {
    return 'More than 1 row in 10 has a problem, so this file cannot be imported. Fix those rows and preview it again.';
  }

  function resultText(r) {
    if (!r) return '';
    if (!r.done && r.failed) {
      return 'Nothing could be saved: ' + plural(r.failed, 'row') + ' could not be saved' +
        (r.skipped ? ' and ' + r.skipped + ' left as they were' : '') +
        '. Preview the file again to see what is left. No money moved and nothing was sent.';
    }
    return 'Imported. ' + plural(r.done || 0, 'row') + ' done, ' + r.skipped + ' left as they were' +
      (r.failed ? ', ' + plural(r.failed, 'row') + ' could not be saved (preview the file again to see what is left)' : '') +
      '. This wrote to your records only: no money moved and nothing was sent.';
  }

  function outcomeWords(o) {
    return { done: 'Done', skipped: 'Left as it was', failed: 'Not saved' }[o] || 'Unknown';
  }

  function detailText(data) {
    if (!data) return '';
    var d = data.detail;
    if (typeof d === 'string') return d;
    if (Array.isArray(d) && d.length && d[0] && d[0].msg) return String(d[0].msg);
    return '';
  }

  /* The words for a commit whose outcome is unknown: the call was lost, or the server stopped
     partway. Rows before that point may be saved, so never say "nothing was imported". */
  var UNKNOWN = ' We could not confirm whether the import finished. Preview the file again to see what is already in your records.';

  /* The words for a refused or failed call. `stage` is 'preview' or 'commit'. Never says the
     import happened, and only says nothing was imported for refusals that come before any
     write (401, 403, 409, 413, 422, 429). */
  function errorWords(res, stage) {
    res = res || {};
    var detail = detailText(res.data);
    var commit = stage === 'commit';
    var nothing = commit ? ' Nothing was imported.' : '';
    switch (res.status) {
      case 0: return 'Could not reach Foundation Layer. Check your connection and try again.' + (commit ? UNKNOWN : '');
      case 401: return 'Your session has ended. Sign in again, then try again.' + nothing;
      case 403:
        if (/tenant-less/.test(detail)) return 'Renters belong to an account, and this sign-in has none, so it cannot import renters.' + nothing;
        if (/financials/.test(detail)) return 'Your role cannot import rent: it needs permission to see rent figures. Ask the owner of this account.' + nothing;
        return 'You do not have permission to import into these properties.' + nothing;
      case 409:
        if (/another rent import/.test(detail)) return 'Another import is running for this account. Wait a minute and try again.' + nothing;
        return 'Your rent records changed since the preview. Preview the file again before importing.' + nothing;
      case 413: return 'This file is too large' + (detail ? ': ' + detail : '') + '.' + nothing;
      case 422:
        if (/more than 10%/.test(detail)) return haltWords() + nothing;
        return 'This file could not be read' + (detail ? ': ' + detail : '') + '.' + nothing;
      case 429:
        if (/rent imports are running/.test(detail)) return 'Too many imports are running right now. Wait a minute and try again.' + nothing;
        return 'Too many tries in a minute. Wait a minute and try again.' + nothing;
      case 503:
        if (/rent ledger/.test(detail)) return 'Recording payments is not switched on yet: the rent ledger needs a database update that has not been applied.' + (commit ? UNKNOWN : '');
        return 'The rent roll needs a database update that has not been applied yet.' + (commit ? UNKNOWN : '');
      default: return 'Something went wrong (error ' + res.status + ').' + (commit ? UNKNOWN : ' Nothing was previewed.');
    }
  }

  /* Whether a failed commit's outcome is unknown (the page then drops the preview, so the next
     step is a fresh preview rather than a blind retry). */
  function commitUnknown(res) {
    var st = (res || {}).status;
    return [401, 403, 409, 413, 422, 429].indexOf(st) < 0;
  }

  var api = {
    esc: esc, money: money, actionWords: actionWords, differenceWords: differenceWords,
    summaryText: summaryText, resultText: resultText, outcomeWords: outcomeWords,
    errorWords: errorWords, detailText: detailText, haltWords: haltWords, commitUnknown: commitUnknown,
  };
  root.FLRentImport = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
