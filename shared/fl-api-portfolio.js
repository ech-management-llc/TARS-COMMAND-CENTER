/* ════════════════════════════════════════════════════════════════
   fl-api-portfolio.js — the portfolio helpers: one property's file, the rent roll, doors (units),
   leases, occupants, the rent ledger and a property's punch tasks.

   Built ON the shared seam in fl-api.js (flApi.callX): no fetch and no token handling here. Every
   method resolves to the status-carrying answer { ok, status, data } and never throws, so a screen
   can say per status what is true: 403 (you can see it but not change it), 404 (not in your account
   any more), 409 (the server refused for a reason it names), 422 (a value it will not take),
   503 (a database update has not been applied yet), 0 (no session, or no answer).

   Nothing here decides who may do what: the server does. ids go through encodeURIComponent.

   Plain helpers that need no network (rent per property, the words for a refusal) sit on
   flPortfolio.util so a screen and the node tests use the same code.
   ════════════════════════════════════════════════════════════════ */
(function () {
  if (window.flPortfolio) return;

  var NO_ANSWER = { ok: false, status: 0, data: null };

  function x(method, path, body) {
    var api = window.flApi;
    if (!api || typeof api.callX !== 'function') return Promise.resolve(NO_ANSWER);
    try {
      return Promise.resolve(api.callX(method, path, body)).then(function (r) {
        return r || NO_ANSWER;
      }, function () { return NO_ANSWER; });
    } catch (e) {
      return Promise.resolve(NO_ANSWER);
    }
  }

  function seg(v) { return encodeURIComponent(String(v == null ? '' : v)); }

  // ?a=1&b=2 from the keys named in `allowed`, skipping blank values; '' when nothing is set.
  function query(opts, allowed) {
    opts = opts || {};
    var q = [];
    allowed.forEach(function (k) {
      var v = opts[k];
      if (v === undefined || v === null || v === '') return;
      q.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
    });
    return q.length ? ('?' + q.join('&')) : '';
  }

  function crud(base, filters) {
    return {
      list: function (opts) { return x('GET', base + query(opts, filters)); },
      get: function (id) { return x('GET', base + '/' + seg(id)); },
      create: function (body) { return x('POST', base, body); },
      update: function (id, patch) { return x('PATCH', base + '/' + seg(id), patch); },
      del: function (id) { return x('DELETE', base + '/' + seg(id)); },
    };
  }

  /* ── plain helpers (no network) ── */

  function num(v) { var n = Number(v); return (v === null || v === undefined || v === '' || !isFinite(n)) ? null : n; }

  // The rent roll's rows grouped per property: doors, how many are let, the monthly rent of the
  // let doors, and whether the money was withheld. hidden=true means "hidden for your role", never
  // a zero. rent=null with hidden=false means no let door has a rent on file.
  function rentByProperty(rows) {
    var out = {};
    (Array.isArray(rows) ? rows : []).forEach(function (r) {
      if (!r || r.property_id == null) return;
      var k = String(r.property_id);
      var g = out[k] || (out[k] = { doors: 0, occupied: 0, committed: 0, rent: null, hidden: false });
      g.doors += 1;
      if (r.amounts_visible === false) g.hidden = true;
      if (r.occupancy === 'committed') g.committed += 1;
      if (r.occupancy === 'occupied') {
        g.occupied += 1;
        var amt = num(r.rent_amount);
        if (amt !== null && r.amounts_visible !== false) g.rent = (g.rent || 0) + amt;
      }
    });
    Object.keys(out).forEach(function (k) {
      if (out[k].hidden) out[k].rent = null;
      else if (out[k].rent !== null) out[k].rent = Math.round(out[k].rent * 100) / 100;
    });
    return out;
  }

  // The plain sentence for "the door count on file and the doors set up disagree", or '' when
  // they agree or nothing is on file to disagree with. Fewer doors set up than listed -> add the
  // missing ones; more set up than listed -> remove the extra ones. Either way the count can change.
  function driftWords(file) {
    if (!file || file.units_count_matches !== false) return '';
    var cached = file.units_count_cached, live = file.units_count;
    var advice = Number(live) > Number(cached)
      ? 'Remove the extra doors, or change the door count on the property.'
      : 'Add the missing doors, or change the door count on the property.';
    return 'This property is listed with ' + cached + ' door' + (cached === 1 ? '' : 's') +
      ', but ' + live + ' door' + (live === 1 ? ' is' : 's are') + ' set up below. ' + advice;
  }

  function trimDot(s) { return String(s || '').replace(/[.\s]+$/, ''); }

  // The server's own sentence on a refusal, when it sent one.
  function serverText(data) {
    var d = data && data.detail;
    if (typeof d === 'string') return d;
    if (d && typeof d === 'object' && typeof d.message === 'string') return d.message;
    if (Array.isArray(d)) {
      return d.map(function (e) {
        var locs = Array.isArray(e && e.loc) ? e.loc : [];
        var loc = locs.filter(function (l) { return typeof l === 'string' && l !== 'body'; }).slice(-1)[0];
        return (loc ? loc.replace(/_/g, ' ') + ': ' : '') + ((e && e.msg) || '');
      }).join(' · ');
    }
    return '';
  }

  // Words for each refusal, per thing and action. Anything not listed falls back to plain words by
  // status. `res` is the { ok, status, data } answer; `authed` says whether a session still exists.
  var WORDS = {
    'property.delete': {
      409: 'A door on this property has lease history. Remove those leases on the Rent Roll first, then delete the property.',
      403: 'Only the person who added this property, or an account administrator, can delete it.',
      404: 'This property is already gone. Reload to see the current list.',
    },
    'property.file': {
      404: 'This property isn\'t in your account any more. It may have been removed, or your access changed.',
      403: 'Your role can\'t open this property.',
    },
    'unit.create': {
      409: 'There is already a door with that label on this property. Pick a different label.',
      403: 'You can see this property but can\'t change it. Ask the account owner for edit access.',
      404: 'This property isn\'t in your account any more. Reload to see the current list.',
    },
    'unit.update': {
      409: 'There is already a door with that label on this property. Pick a different label.',
      403: 'You can see this property but can\'t change it. Ask the account owner for edit access.',
      404: 'This door isn\'t in your account any more. Reload to see the current doors.',
    },
    'unit.delete': {
      409: 'This door has lease history. End and remove its leases on the Rent Roll first, then remove the door.',
      403: 'You can see this property but can\'t change it. Ask the account owner for edit access.',
      404: 'This door is already gone. Reload to see the current doors.',
    },
  };

  function refusal(res, what, authed) {
    var st = res ? res.status : 0;
    var table = WORDS[what] || {};
    if (st === 0) {
      return authed === false
        ? 'Your session has ended. Sign in again, then try again.'
        : 'The server didn\'t answer. Check your connection and try again.';
    }
    if (table[st]) return table[st];
    var said = serverText(res && res.data);
    if (st === 403) return 'Your role can\'t do that here.';
    if (st === 404) return 'That isn\'t in your account any more. Reload to see the current list.';
    if (st === 409) return said ? trimDot(said) + '.' : 'The server refused because of a conflict with what is already saved.';
    if (st === 422) return said ? 'The server didn\'t accept a value: ' + trimDot(said) + '.' : 'The server didn\'t accept one of the values. Check them and try again.';
    if (st === 503) return 'This part needs a database update that hasn\'t been applied yet.';
    if (st >= 500) return 'The server had a problem. Try again in a moment.';
    return said ? trimDot(said) + '.' : 'The server refused the change.';
  }

  window.flPortfolio = {
    // GET /api/properties/{id}/file — the property and everything hanging off it, in one call.
    file: function (propertyId) { return x('GET', '/api/properties/' + seg(propertyId) + '/file'); },
    properties: {
      file: function (propertyId) { return x('GET', '/api/properties/' + seg(propertyId) + '/file'); },
      // status-carrying delete: 409 lease history · 403 not the creator or an admin · 404 gone
      delX: function (propertyId) { return x('DELETE', '/api/properties/' + seg(propertyId)); },
    },
    // GET /api/rent-roll — every door, current lease and balance; opts: property_id, entity_code, as_of
    rentRoll: function (opts) {
      return x('GET', '/api/rent-roll' + query(opts, ['property_id', 'entity_code', 'as_of']));
    },
    units: crud('/api/units', ['property_id', 'status']),
    leases: crud('/api/leases', ['unit_id', 'occupant_id', 'property_id', 'status']),
    occupants: crud('/api/occupants', ['search']),
    ledger: (function () {
      var c = crud('/api/rent-ledger', ['lease_id', 'unit_id', 'property_id', 'kind', 'since', 'until']);
      // GET /api/rent-ledger/rollup takes property_id, unit_id and as_of only (no entity_code)
      c.rollup = function (opts) {
        return x('GET', '/api/rent-ledger/rollup' + query(opts, ['property_id', 'unit_id', 'as_of']));
      };
      // books only: writes this month's rent CHARGES for the active leases on a property; moves no money
      c.generate = function (body) { return x('POST', '/api/rent-ledger/generate', body); };
      return c;
    })(),
    punchTasks: {
      list: function (opts) { return x('GET', '/api/punch-tasks' + query(opts, ['property_id'])); },
    },
    util: {
      query: query,
      rentByProperty: rentByProperty,
      driftWords: driftWords,
      serverText: serverText,
      refusal: refusal,
    },
  };
})();
