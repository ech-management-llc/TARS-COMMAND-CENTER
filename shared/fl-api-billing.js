/* ════════════════════════════════════════════════════════════════
   fl-api-billing.js — the account's plan and add-ons, as the SERVER has them (W5-04).

   Before this file the board decided which paid layers were on from the registry alone, and the
   Plans & Billing screen showed a hard-coded "Foundation" plan. Both now read the server's answer:
   GET /api/billing/plan (W5-03b), or GET /api/entitlements when the plan route is not deployed
   (404). Nothing is kept in the browser's storage: the answer lives in memory for this visit.
   Load it after fl-auth.js and fl-api.js.

   window.flPlan — the API client (status-carrying {ok, status, data}; status 0 = no answer; never
   throws):
     read()             GET  /api/billing/plan
     entitlements()     GET  /api/entitlements
     checkout(feature)  POST /api/billing/checkout {feature}
     portal()           POST /api/billing/portal
     layerCheckout()    GET  /api/billing/catalog -> data {layer_checkout_enabled} (the server's
                        layer_billing_enabled: checkout of any add-on except text_tars also needs
                        it; false when not reported or not read, so a missing answer fails closed)
   and pure helpers (tested without a browser):
     normalize(planAnswer, entAnswer, registry) -> {
        source: 'server' | 'entitlements' | 'none',
        plan: string | null,                      the server's plan name ('foundation'), or null
        features: {<feature>: {feature, label, status, seats, offered, layer_ids}},
        order: [<feature>...],                    the server's order
        checkoutEnabled, portalEnabled,           the server's billing_checkout_enabled (one switch
                                                  for both; the portal answers 409 until something
                                                  was bought)
        layerCheckoutEnabled,                     false here; the screen sets it from layerCheckout()
                                                  (the plan answer does not carry layer_billing_enabled)
        provisioned,                              false while database update 076 is missing
        note,                                     plain words for that, or ''
        problem, status,                          plain words + HTTP status when nothing was read
        layerFeature: {<layer id>: <feature>} }   for the registry's paid (entitled:false) layers
       The shape it reads is W5-03b's exactly: {tenant_id, plan:'foundation',
       features:[{feature, label, status, seats, offered}], checkout_enabled, mode, provisioned,
       source:'server'}. There is no price and no who-may-buy field: the server's owner-only 403 is
       the only gate, and the screen words that 403.
     featureFor(layer, norm)    layer.feature (registry), else a server layer_ids match, else
                                LAYER_FEATURE; null when the layer is not a paid feature
     isActive(layer, norm)      true only when that feature's status is 'active'
     safeTarget(url, origin)    the url only when it is an absolute https link whose parsed origin is
                                exactly `origin` (no user/password part); otherwise null
     problem(answer, kind)      plain words for a failed read / checkout / portal call
     needsLayerSwitch(feature)  true for every feature except text_tars (W5-03b: the server refuses
                                checkout of those while layer_billing_enabled is off)
     LAYER_FEATURE, CHECKOUT_ORIGIN, PORTAL_ORIGIN, statusWords(status)

   THE BOARD ONLY DISPLAYS. A layer shown here as on is still checked by the server on every read
   (require_entitlement, investor_gate); hiding or showing a tile is never access control.
   ════════════════════════════════════════════════════════════════ */
(function () {
  if (window.flPlan) return;

  var NO_ANSWER = { ok: false, status: 0, data: null };
  var CHECKOUT_ORIGIN = 'https://checkout.stripe.com';
  var PORTAL_ORIGIN = 'https://billing.stripe.com';
  // Used only when neither the registry entry (layer.feature) nor the server (layer_ids) names the feature.
  // The one add-on the server sells under billing_checkout_enabled alone (billing.FEATURE, W5-03b).
  var SWITCH_FREE_FEATURE = 'text_tars';
  var LAYER_FEATURE = { 'investor-reporting': 'investor_reporting', 'tenant-portal': 'tenant_portal' };
  var STATUSES = { active: 1, past_due: 1, canceled: 1, inactive: 1 };
  var FEATURE_RE = /^[a-z][a-z0-9_]{0,63}$/;

  var NEEDS_UPDATE_NOTE = 'Part of this needs a database update that has not been applied yet, ' +
    'so add-ons are read through the account owner for now.';
  var OFF_WORDS = 'Paying online is not turned on yet. Nothing was charged.';

  function own(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }

  function callX(method, path, body) {
    if (!window.flApi || typeof flApi.callX !== 'function') return Promise.resolve(NO_ANSWER);
    try {
      return Promise.resolve(flApi.callX(method, path, body)).then(function (r) {
        return (r && typeof r === 'object' && typeof r.status === 'number') ? r : NO_ANSWER;
      }, function () { return NO_ANSWER; });
    } catch (e) { return Promise.resolve(NO_ANSWER); }
  }

  function detailOf(answer) {
    var d = answer && answer.data;
    return (d && typeof d.detail === 'string') ? d.detail : '';
  }

  function cleanStatus(s) { return (typeof s === 'string' && STATUSES[s]) ? s : 'inactive'; }
  function cleanSeats(n) {
    var v = typeof n === 'number' ? n : parseInt(n, 10);
    return (isFinite(v) && v > 0) ? Math.floor(v) : 0;
  }
  function cleanIds(a) {
    if (!Array.isArray(a)) return [];
    return a.filter(function (x) { return typeof x === 'string' && x.length > 0 && x.length <= 80; });
  }

  function featureRow(src, fromPlan) {
    var f = src && src.feature;
    if (typeof f !== 'string' || !FEATURE_RE.test(f)) return null;
    return {
      feature: f,
      label: (typeof src.label === 'string' && src.label) ? src.label : f,
      status: cleanStatus(src.status),
      seats: cleanSeats(src.seats),
      // the entitlements list says nothing about what is for sale: never offered from there
      offered: fromPlan ? src.offered === true : false,
      layer_ids: cleanIds(src.layer_ids)
    };
  }

  var SUPPORT_READ_WORDS = 'Platform support sign-ins have no plan of their own; open an account to see its plan.';
  // Plain words for a failed call. kind: 'read' (the plan), 'checkout', 'portal'.
  function problem(answer, kind) {
    var st = answer && typeof answer.status === 'number' ? answer.status : 0;
    var d = detailOf(answer).toLowerCase();
    var buying = kind === 'checkout' || kind === 'portal';
    var tail = buying ? ' Nothing was charged.' : '';
    if (st === 0) return 'Could not reach the server.' + tail;
    if (st === 401) return 'Your session expired. Sign in again.' + tail;
    if (st === 403) {
      if (kind === 'checkout') return 'Ask your account owner to add this layer.' + tail;
      if (kind === 'portal') return 'Ask your account owner: only they can manage billing.';
      return 'This account has no access to a plan yet.';
    }
    if (st === 409) {
      if (d.indexOf('already active') >= 0) return 'This add-on is already active on your account.' + tail;
      if (d.indexOf('no company') >= 0) return 'This account has no company yet. Create your first company first.' + tail;
      if (d.indexOf('nothing has been bought') >= 0 || d.indexOf('no billing account') >= 0)
        return 'Nothing has been bought on this account yet, so there is no billing page.';
      return 'The server could not do that for this account right now.' + tail;
    }
    if (st === 422) {
      if (kind === 'checkout') return 'This add-on is not offered right now.' + tail;
      // a platform-support (genesis) sign-in reading the plan with no account named: it has no plan of its own
      if (kind === 'read' && (d.indexOf('support read') >= 0 || d.indexOf('tenant_id is required') >= 0))
        return SUPPORT_READ_WORDS;
      return 'The server could not read that request.' + tail;
    }
    if (st === 503) {
      if (d.indexOf('database update') >= 0) return 'This needs a database update that has not been applied yet.' + tail;
      if (buying) return OFF_WORDS;
      return 'This is not turned on yet.';
    }
    if (st === 502) return 'Stripe could not open the page just now. Try again later.' + tail;
    if (st === 404) return 'The server does not have this yet.' + tail;
    return (buying ? 'Could not start that just now.' : 'Could not read your plan just now.') + tail;
  }

  function featureFor(layer, norm) {
    if (!layer || typeof layer !== 'object') return null;
    if (typeof layer.feature === 'string' && FEATURE_RE.test(layer.feature)) return layer.feature;
    var feats = (norm && norm.features) || {};
    var order = (norm && norm.order) || [];
    for (var i = 0; i < order.length; i++) {
      var row = feats[order[i]];
      if (row && row.layer_ids.indexOf(layer.id) >= 0) return row.feature;
    }
    return own(LAYER_FEATURE, layer.id) ? LAYER_FEATURE[layer.id] : null;
  }

  function isActive(layer, norm) {
    var f = featureFor(layer, norm);
    if (!f || !norm || !norm.features || !own(norm.features, f)) return false;
    return norm.features[f].status === 'active';
  }

  function normalize(planAns, entAns, registry) {
    var out = { source: 'none', plan: null, features: {}, order: [], checkoutEnabled: false,
      portalEnabled: false, layerCheckoutEnabled: false, provisioned: true, mode: null, note: '', problem: '', status: 0,
      layerFeature: {} };
    var st = planAns && typeof planAns.status === 'number' ? planAns.status : 0;
    out.status = st;
    var d = planAns && planAns.ok ? planAns.data : null;

    function add(row) {
      if (!row || own(out.features, row.feature)) return;
      out.features[row.feature] = row; out.order.push(row.feature);
    }

    if (d && typeof d === 'object' && !Array.isArray(d) && Array.isArray(d.features)) {
      out.source = 'server';
      out.plan = (typeof d.plan === 'string' && d.plan) ? d.plan : null;
      d.features.forEach(function (f) { add(featureRow(f, true)); });
      out.checkoutEnabled = d.checkout_enabled === true;
      out.portalEnabled = out.checkoutEnabled;
      out.provisioned = d.provisioned !== false;
      out.mode = typeof d.mode === 'string' ? d.mode : null;
      if (!out.provisioned) out.note = NEEDS_UPDATE_NOTE;
    } else if (st === 404) {
      // the plan route is not deployed: fall back to the account's entitlement rows
      var rows = entAns && entAns.ok && Array.isArray(entAns.data) ? entAns.data : null;
      if (rows) {
        out.source = 'entitlements';
        rows.forEach(function (r) { add(featureRow(r, false)); });
      } else {
        out.status = entAns && typeof entAns.status === 'number' ? entAns.status : 0;
        out.problem = problem(entAns || NO_ANSWER, 'read');
      }
    } else {
      out.problem = planAns && planAns.ok ? 'The server answered in a shape this screen does not know.'
        : problem(planAns || NO_ANSWER, 'read');
      if (st === 503 && detailOf(planAns).toLowerCase().indexOf('database update') >= 0) {
        out.provisioned = false;
        out.note = 'This needs a database update that has not been applied yet.';
      }
    }

    var layers = (registry && Array.isArray(registry.layers)) ? registry.layers
      : (Array.isArray(registry) ? registry : []);
    layers.forEach(function (l) {
      if (!l || l.entitled !== false || typeof l.id !== 'string') return;
      var f = featureFor(l, out);
      if (f) out.layerFeature[l.id] = f;
    });
    return out;
  }

  function safeTarget(url, origin) {
    if (typeof url !== 'string' || typeof origin !== 'string' || !url) return null;
    var U = (typeof URL === 'function') ? URL : (window.URL || null);
    if (!U) return null;
    var u;
    try { u = new U(url); } catch (e) { return null; }
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.origin === origin ? u.href : null;
  }

  function statusWords(s) {
    return { active: 'on', past_due: 'payment past due', canceled: 'canceled', inactive: 'not on' }[cleanStatus(s)];
  }

  window.flPlan = {
    read: function () { return callX('GET', '/api/billing/plan'); },
    entitlements: function () { return callX('GET', '/api/entitlements'); },
    checkout: function (feature) {
      if (typeof feature !== 'string' || !FEATURE_RE.test(feature)) return Promise.resolve(NO_ANSWER);
      return callX('POST', '/api/billing/checkout', { feature: feature });
    },
    portal: function () { return callX('POST', '/api/billing/portal'); },
    layerCheckout: function () {
      return callX('GET', '/api/billing/catalog').then(function (r) {
        var d = r && r.ok && r.data && typeof r.data === 'object' ? r.data : null;
        return { ok: !!(r && r.ok), status: r ? r.status : 0,
          data: { layer_checkout_enabled: !!(d && d.layer_checkout_enabled === true) } };
      });
    },
    needsLayerSwitch: function (feature) { return feature !== SWITCH_FREE_FEATURE; },
    normalize: normalize,
    featureFor: featureFor,
    isActive: isActive,
    safeTarget: safeTarget,
    problem: problem,
    statusWords: statusWords,
    LAYER_FEATURE: LAYER_FEATURE,
    CHECKOUT_ORIGIN: CHECKOUT_ORIGIN,
    PORTAL_ORIGIN: PORTAL_ORIGIN,
    OFF_WORDS: OFF_WORDS
  };
})();
