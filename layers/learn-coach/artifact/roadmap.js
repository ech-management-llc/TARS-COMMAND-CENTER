/* ════════════════════════════════════════════════════════════════
   roadmap.js — the Learn tile's first-deal roadmap, worked out from the account's own records
   (W2-02). Pure: no DOM, no network. Run by tests/w2_02_goals_learn.test.js.

     LearnRoadmap.derive({ deals, properties, leases })  ->  {
       known,      true when deals or properties could be read
       steps,      [{ n, key, label, meaning, state }]   state: done | here | next | open
       current,    the step number you are on (null when unknown or all done)
       complete,   every step done
       basis       one plain sentence saying what the answer was worked out from
     }

   Inputs are the API lists (/api/deals, /api/properties, /api/leases). null means "could not be
   read" (signed out, refused, unreachable) — never the same as an empty list.

   THE RULES (one place; a step is done when ANY record shows it):
     1 Find     a deal past Find (analyzer / decider / won) or any property
     2 Analyze  a deal at decider or won, or any property
     3 Fund     a deal won, or any property (decider = lining up the money: Fund is "here")
     4 Close    a deal won, or any property
     5 Fix      a property that is occupied, vacant or listed, or an active lease
                (a property in rehab = Fix is "here")
     6 Lease    a property occupied, or an active lease
   Dead deals count for nothing. The step you are on is the first step not done.
   ════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  var STEPS = [
    { n: 1, key: 'find', label: 'Find', meaning: 'Get a property under contract' },
    { n: 2, key: 'analyze', label: 'Analyze', meaning: 'Make sure the numbers work' },
    { n: 3, key: 'fund', label: 'Fund', meaning: 'Line up the loan' },
    { n: 4, key: 'close', label: 'Close', meaning: 'Sign and take ownership' },
    { n: 5, key: 'fix', label: 'Fix', meaning: 'Renovate to rent-ready' },
    { n: 6, key: 'lease', label: 'Lease', meaning: 'Get a paying tenant in' }
  ];

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  function derive(input) {
    input = input || {};
    var dealsIn = Array.isArray(input.deals) ? input.deals : null;
    var propsIn = Array.isArray(input.properties) ? input.properties : null;
    var leasesIn = Array.isArray(input.leases) ? input.leases : null;

    if (dealsIn === null && propsIn === null) {
      return {
        known: false, current: null, complete: false,
        steps: STEPS.map(function (s) { return { n: s.n, key: s.key, label: s.label, meaning: s.meaning, state: 'open' }; }),
        basis: 'Your deals and properties could not be read, so no step is marked.'
      };
    }

    var deals = (dealsIn || []).filter(function (d) { return d && d.stage !== 'dead'; });
    var props = (propsIn || []).filter(function (p) { return !!p; });
    var stages = {};
    deals.forEach(function (d) { stages[d.stage] = true; });
    var hasProp = props.length > 0;
    var won = !!stages.won;
    var activeLease = !!leasesIn && leasesIn.some(function (l) { return l && l.status === 'active'; });
    function propIs() {
      var want = Array.prototype.slice.call(arguments);
      return props.some(function (p) { return want.indexOf(p.status) >= 0; });
    }

    var done = {
      find: hasProp || won || !!stages.analyzer || !!stages.decider,
      analyze: hasProp || won || !!stages.decider,
      fund: hasProp || won,
      close: hasProp || won,
      fix: propIs('occupied', 'vacant', 'listed') || activeLease,
      lease: propIs('occupied') || activeLease
    };
    var current = null;
    for (var i = 0; i < STEPS.length; i++) {
      if (!done[STEPS[i].key]) { current = STEPS[i].n; break; }
    }
    var steps = STEPS.map(function (s) {
      var state = done[s.key] ? 'done' : (s.n === current ? 'here' : 'next');
      return { n: s.n, key: s.key, label: s.label, meaning: s.meaning, state: state };
    });

    var bits = [];
    if (dealsIn !== null) bits.push(plural(deals.length, 'open deal', 'open deals'));
    if (propsIn !== null) bits.push(plural(props.length, 'property', 'properties'));
    if (leasesIn !== null) bits.push(plural(leasesIn.filter(function (l) { return l && l.status === 'active'; }).length, 'active lease', 'active leases'));
    var basis = 'Worked out from ' + bits.join(', ') + ' in your account.';
    if (!deals.length && !props.length) basis = 'No deals or properties in your account yet. Start in Deal Finder.';
    var missing = [];
    if (dealsIn === null) missing.push('deals');
    if (propsIn === null) missing.push('properties');
    if (leasesIn === null) missing.push('leases');
    if (missing.length) basis += ' Your ' + missing.join(' and ') + ' could not be read, so a later step may already be done.';
    return { known: true, steps: steps, current: current, complete: current === null, basis: basis };
  }

  var api = { STEPS: STEPS, derive: derive };
  if (!root.LearnRoadmap) root.LearnRoadmap = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
