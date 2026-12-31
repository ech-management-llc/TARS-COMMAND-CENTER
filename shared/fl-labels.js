/* ════════════════════════════════════════════════════════════════
   fl-labels.js — plain words for the API's stored codes (W2-23, Rule 24).

   The API stores short codes ('in_progress', 'awaiting_vendor', 'med', '7yr', 'bank_account').
   A non-technical owner should never read one of those on a screen. This file is the ONE map
   from a stored code to the words a tile shows, so every records tile says the same thing.

     FLLabels.label('work_order_status', 'awaiting_vendor')   -> 'Waiting on vendor'
     FLLabels.label('retention', '7yr')                       -> 'Keep 7 years'
     FLLabels.label('work_order_priority', null, 'Not set')   -> 'Not set'
     FLLabels.options('work_order_status')                    -> [{value:'open', label:'Open'}, ...]
     FLLabels.humanize('on_hold')                             -> 'On hold'

   Rules:
   • The stored code is what is SENT back to the API; only the label is shown. options() keeps the
     API's own order, so a select built from it offers exactly the vocabulary the server accepts.
   • A code this file does not know (a newer server, a custom kind) is never hidden and never
     guessed at: it is shown humanized ('roof_leak' -> 'Roof leak'), so the screen still tells the
     truth about what is stored.
   • A blank value (null, undefined, '') returns the caller's `empty` text, or '' when none given.
   • Labels are plain text. Callers still pass them through their escaper before they reach HTML.

   The vocabularies mirror the API's models (src/models/*.py STATUSES / KINDS / PRIORITIES …),
   the document kinds in src/routes/documents.py and src/services/sensitive_forms.py, and the
   admin_record_kinds lookup (patch 039). Works in the browser (window.FLLabels) and in node
   (module.exports) so the board's tests can read the same map.
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  // Each group lists [code, label] pairs in the API's own order.
  var GROUPS = {
    // Maintenance — src/models/work_order.py
    work_order_status: [
      ['open', 'Open'], ['in_progress', 'In progress'],
      ['awaiting_vendor', 'Waiting on vendor'], ['done', 'Done']
    ],
    work_order_priority: [
      ['low', 'Low'], ['med', 'Medium'], ['high', 'High'], ['urgent', 'Urgent (emergency)']
    ],
    // Vendors & Payables — src/models/payable.py
    payable_status: [['unpaid', 'Not paid yet'], ['paid', 'Paid'], ['void', 'Cancelled (void)']],
    // Build & Renovate — src/models/reno_project.py
    reno_project_status: [
      ['planned', 'Planned'], ['active', 'Under way'], ['complete', 'Finished'], ['on_hold', 'On hold']
    ],
    reno_cost_tier: [['low', 'Light'], ['mid', 'Medium'], ['high', 'Heavy']],
    // Source-of-truth records (fl-records-tile.js) — admin_record_kinds, patch 039
    record_kind: [
      ['personal_info', 'Personal information'], ['bank_account', 'Bank account'],
      ['loan', 'Loan'], ['vendor', 'Vendor or professional'], ['lease', 'Lease'],
      ['entity_formation', 'Company formation papers'], ['insurance', 'Insurance'],
      ['online_account', 'Online account']   // W2-38, patch 062 (Resources)
    ],
    retention: [['permanent', 'Keep permanently'], ['7yr', 'Keep 7 years'], ['3yr', 'Keep 3 years']],
    // Documents — src/routes/documents.py CONSTRUCTION_KINDS + sensitive_forms.SENSITIVE_DOC_KINDS
    document_kind: [
      ['report', 'Report'], ['letter', 'Letter'], ['financial_report', 'Financial report'],
      ['deal_analysis', 'Deal analysis'],
      ['general', 'General document'], ['maintenance', 'Maintenance document'],
      ['blueprint', 'Blueprint'], ['arch_drawing', 'Architect drawing'], ['rendering', 'Rendering'],
      ['quote', 'Quote'], ['takeoff', 'Material takeoff'], ['permit', 'Permit'],
      ['spec', 'Specification'], ['submittal', 'Submittal'], ['change_order', 'Change order'],
      ['site_photo', 'Site photo'], ['permits_codes', 'Permits and codes'],
      ['tax_return', 'Tax return'], ['tax_form_1099', 'Form 1099'], ['tax_form_w2', 'Form W-2'],
      ['tax_form_w4', 'Form W-4'], ['tax_form_i9', 'Form I-9'], ['tax_form_k1', 'Schedule K-1'],
      ['ein_letter', 'EIN letter'], ['ssn_tin_doc', 'SSN or TIN document'],
      ['owner_pii', 'Owner ID document'], ['inbound_unclassified', 'Not yet sorted (from email)']
    ],
    // Compliance — src/models/compliance_item.py
    compliance_kind: [
      ['permit', 'Permit'], ['inspection', 'Inspection'], ['license', 'License'],
      ['registration', 'Registration'], ['other', 'Other']
    ],
    compliance_status: [['open', 'Open'], ['satisfied', 'Done'], ['expired', 'Expired']],
    // Calendar deadlines — src/models/deadline.py
    deadline_type: [
      ['filing', 'Filing'], ['loan', 'Loan'], ['insurance', 'Insurance'], ['lease', 'Lease'],
      ['tax', 'Tax'], ['other', 'Other']
    ],
    // Recurring — src/models/recurring.py
    recurring_cadence: [
      ['weekly', 'Every week'], ['monthly', 'Every month'], ['quarterly', 'Every quarter'],
      ['annual', 'Every year']
    ],
    // Deals — src/models/deal.py
    deal_stage: [
      ['finder', 'Found'], ['analyzer', 'Being analyzed'], ['decider', 'Waiting for a decision'],
      ['won', 'Won'], ['dead', 'Passed on']
    ],
    deal_verdict: [['good', 'Good deal'], ['marginal', 'Borderline'], ['skip', 'Skip it']],
    // Properties and units — src/models/property.py, unit.py
    property_status: [
      ['occupied', 'Occupied'], ['vacant', 'Vacant'], ['rehab', 'Being renovated'], ['listed', 'Listed']
    ],
    unit_status: [
      ['vacant', 'Vacant'], ['occupied', 'Occupied'], ['down', 'Out of service'],
      ['rehab', 'Being renovated']
    ],
    // Leases, applicants, listings — lease.py, applicant.py, listing.py
    lease_status: [['draft', 'Draft'], ['active', 'Active'], ['ended', 'Ended'], ['broken', 'Broken early']],
    applicant_status: [
      ['applied', 'Applied'], ['screening', 'Being screened'], ['approved', 'Approved'],
      ['denied', 'Denied'], ['withdrawn', 'Withdrew'], ['leased', 'Signed a lease']
    ],
    listing_status: [['draft', 'Draft'], ['published', 'Live'], ['archived', 'Taken down']],
    // Rent ledger, reserves — rent_ledger.py, reserve.py
    rent_ledger_kind: [['charge', 'Charge'], ['payment', 'Payment'], ['credit', 'Credit'], ['fee', 'Fee']],
    reserve_kind: [['reserve', 'Reserve'], ['capex', 'Capital project']],
    // Legal — legal_matter.py
    legal_kind: [
      ['eviction', 'Eviction'], ['dispute', 'Dispute'], ['contract', 'Contract'],
      ['insurance_claim', 'Insurance claim'], ['compliance', 'Compliance'], ['other', 'Other']
    ],
    legal_status: [['open', 'Open'], ['pending', 'Waiting'], ['closed', 'Closed']],
    // Punch list — punch_task.py
    punch_status: [['open', 'To do'], ['done', 'Done']],
    punch_priority: [['low', 'Low'], ['normal', 'Normal'], ['high', 'High']],
    // Goals, business plan — goal.py, business_plan.py
    goal_metric: [
      ['noi', 'Net operating income'], ['revenue', 'Revenue'], ['doors', 'Number of doors'],
      ['ltv', 'Loan-to-value'], ['per_door', 'Per-door figure'], ['custom', 'Your own measure']
    ],
    goal_status: [['active', 'Working on it'], ['met', 'Reached'], ['abandoned', 'Dropped']],
    business_plan_status: [['draft', 'Draft'], ['active', 'In use'], ['archived', 'Put away']],
    // Feedback — feedback.py
    feedback_severity: [
      ['blocker', 'Stops my work'], ['bug', 'Something is wrong'], ['confusing', 'Confusing'],
      ['idea', 'Idea']
    ],
    feedback_status: [['new', 'New'], ['triaged', 'Looked at'], ['closed', 'Closed']],
    // Team & Access — grant levels and the server's resolved role (GET /api/me)
    access_level: [['view', 'Can view'], ['edit', 'Can edit']],
    account_role: [
      ['genesis', 'Platform owner'], ['owner', 'Account owner'], ['user', 'Team member'],
      ['api_service', 'Service account']
    ]
  };

  // code -> label lookup per group, built once
  var MAPS = {};
  Object.keys(GROUPS).forEach(function (g) {
    var m = {};
    GROUPS[g].forEach(function (pair) { m[pair[0]] = pair[1]; });
    MAPS[g] = m;
  });

  function blank(v) { return v == null || v === ''; }

  // 'roof_leak' -> 'Roof leak'. Shown for a code this file does not know, never hidden.
  function humanize(v) {
    if (blank(v)) return '';
    var s = String(v).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
  }

  function label(group, value, empty) {
    if (blank(value)) return empty == null ? '' : String(empty);
    var m = MAPS[group];
    var key = String(value);
    if (m && Object.prototype.hasOwnProperty.call(m, key)) return m[key];
    return humanize(key);
  }

  // [{value, label}] in the API's order — for building a <select>.
  function options(group) {
    return (GROUPS[group] || []).map(function (pair) { return { value: pair[0], label: pair[1] }; });
  }

  // the stored codes of a group, in order (what the server accepts)
  function codes(group) {
    return (GROUPS[group] || []).map(function (pair) { return pair[0]; });
  }

  function has(group, value) {
    return !!(MAPS[group] && Object.prototype.hasOwnProperty.call(MAPS[group], String(value)));
  }

  var api = {
    label: label, options: options, codes: codes, has: has, humanize: humanize,
    groups: function () { return Object.keys(GROUPS); }
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && !root.FLLabels) root.FLLabels = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
