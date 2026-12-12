/* people.js — the People section of the Employees screen (W4-12).

   Your human staff, kept apart from the AI staff above it. Each person is an admin record of the kind
   'employee' (FL patch 072), drawn by the shared records renderer (shared/fl-records-tile.js): add, edit,
   delete, and the linked-documents strip on each card, where a W-4 or I-9 attaches (an upload is re-tiered
   by the server, so a tax or ID form lands sensitive and shows locked here).

   The kind arrives with a database update. Before anything is drawn, start() asks the server which record
   kinds exist (GET /api/admin-records/kinds) and acts on kindState():
     live           the kind is listed and this account may read it -> FLRecordsTile.mount(CONFIG)
     locked         listed, readable:false (no financial access)     -> a sentence, no list call
     not_applied    not listed (patch 072 not applied yet)           -> a sentence, nothing can be saved
     not_on_server  404 (an older server)                            -> a sentence
     error          anything else                                    -> a sentence, reload later
   Signed out, start() makes no call at all: the page's own sign-in card covers that.

   Only the last 4 digits of an SSN are kept (FL refuses a full SSN, tax ID or account number). Nothing here
   pays anyone: pay type, rate and schedule are facts on file only.

   Every sentence reaches the page through textContent; esc() (all five characters) is here for anything
   that ever has to be markup. No inline handlers. This file never reads who is signed in, never touches
   the AI-staff hire keys and never writes browser storage.

   UMD: window.FLPeople in the page, module.exports under node. */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.FLPeople = api;
  if (root && root.document && typeof root.document.getElementById === 'function') api.start();
})(typeof window !== 'undefined' ? window : this, function (root) {
  'use strict';

  var ROOT_ID = 'people-body';
  var KIND = 'employee';

  // The option strings are byte-equal to patch 072's patterns (FL refuses anything else).
  var CONFIG = {
    kind: KIND,
    rootId: ROOT_ID,
    title: 'People',
    icon: '👥',
    labelLabel: 'Full name',
    entityLink: true,                       // which company employs them
    retentionDefault: '7yr',
    // fixed page markup (never data), so the renderer shows it as written
    blurb: 'These are your <b>human staff</b>, kept apart from the AI staff above. Only the <b>last 4 digits</b> of a ' +
           'Social Security number are kept, never the full number. <b>Anything blank stays unknown.</b> Pay facts are a ' +
           'record only: nothing here pays anyone. Attach a W-4 or I-9 on the person&#39;s card; tax and ID forms stay locked.',
    fields: [
      { key: 'title', label: 'Title or role', type: 'text', ph: 'leasing agent · maintenance' },
      { key: 'employment_type', label: 'Employment type', type: 'select', options: ['Full-time', 'Part-time', 'Contractor'] },
      { key: 'status', label: 'Status', type: 'select', options: ['Active', 'On leave', 'Ended'] },
      { key: 'start_date', label: 'Start date', type: 'date' },
      { key: 'end_date', label: 'End date', type: 'date' },
      { key: 'pay_type', label: 'Pay type', type: 'select', options: ['Hourly', 'Salary', 'Per job'] },
      { key: 'pay_rate', label: 'Pay rate ($)', type: 'number', ph: 'per hour, year or job' },
      { key: 'pay_schedule', label: 'Pay schedule', type: 'select', options: ['Weekly', 'Every two weeks', 'Twice a month', 'Monthly'] },
      { key: 'phone', label: 'Phone', type: 'text' },
      { key: 'email', label: 'Email', type: 'text' },
      { key: 'mailing_address', label: 'Mailing address', type: 'textarea' },
      { key: 'emergency_contact_name', label: 'Emergency contact', type: 'text', ph: 'a name' },
      { key: 'emergency_contact_phone', label: 'Emergency contact phone', type: 'text' },
      { key: 'ssn_last4', label: 'SSN, last 4', type: 'text', ph: '•••• 1234', digits: 4,
        why: 'the full Social Security number does not belong here' }
    ]
  };

  var WORDS = {
    loading: 'Loading your people…',
    locked: 'People records are limited to people with financial access on this account. Ask the account owner.',
    not_applied: 'People needs a database update that has not been applied yet, so nothing can be saved here. Nothing is lost.',
    not_on_server: 'People is not on this server yet, so nothing can be saved here.',
    error: 'Couldn’t check whether People is switched on. Reload in a moment.'
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Pure: the answer of GET /api/admin-records/kinds (a callX result) -> one of five states.
  function kindState(res) {
    if (res && res.ok && res.data && Array.isArray(res.data.kinds)) {
      var entry = null;
      for (var i = 0; i < res.data.kinds.length; i++) {
        var k = res.data.kinds[i];
        if (k && k.kind === KIND) { entry = k; break; }
      }
      if (!entry) return 'not_applied';
      if (entry.readable === false) return 'locked';
      return 'live';
    }
    if (res && res.status === 404) return 'not_on_server';
    return 'error';
  }

  function say(text) {
    var doc = root && root.document;
    var host = doc && doc.getElementById(ROOT_ID);
    if (!host) return;
    while (host.firstChild) host.removeChild(host.firstChild);
    var line = doc.createElement('div');
    line.className = 'small muted';
    line.textContent = text;
    host.appendChild(line);
  }

  function act(state) {
    if (state === 'live') {
      var tile = root && root.FLRecordsTile;
      if (tile && typeof tile.mount === 'function') tile.mount(CONFIG);
      else say(WORDS.error);
      return state;
    }
    say(WORDS[state] || WORDS.error);
    return state;
  }

  // Runs on load. Resolves to the state it acted on (null when signed out: no call is made).
  function start() {
    var api = root && root.flApi;
    if (!(api && typeof api.authed === 'function' && api.authed() && typeof api.callX === 'function')) {
      return Promise.resolve(null);
    }
    return Promise.resolve()
      .then(function () { return api.callX('GET', '/api/admin-records/kinds'); })
      .then(function (res) { return act(kindState(res)); }, function () { return act('error'); });
  }

  return { CONFIG: CONFIG, WORDS: WORDS, kindState: kindState, start: start, esc: esc };
});
