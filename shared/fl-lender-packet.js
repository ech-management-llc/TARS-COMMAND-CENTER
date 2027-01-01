/* ════════════════════════════════════════════════════════════════
   fl-lender-packet.js — the Lender Packet screen's reads, words and drawing (W2-11).

   Two packets, both computed by the server from the account's own records:
     company view   GET /api/lender-packet[?entity_code=]       per-company value, loan balance and
                    loan-to-value, totals that NAME the companies included and left out, the loans,
                    and the plan the owner marked as the one lenders see (or the plain note).
     property view  GET /api/lender-packet/property/{id}[?owner=] purchase, rehab from the renovation
                    projects, value, rents, loans on the property, and the refinance scenarios at
                    the loan-to-value bands saved in this tile's settings (70% and 80% by default).

   Built ON the shared seam (flApi.callX): no fetch and no token handling here; every read resolves
   to { ok, status, data } and never throws. Every value drawn goes through esc() (all five
   characters). A figure the server sends as null is "not recorded", never $0.

   Nothing here sends anything. Emailing a packet to a lender is not built (it stays switched off
   until the owner turns it on, W5-06). "Print / Save as PDF" is the browser's own print dialog.
   "Save to Administration" files the packet on the screen as a PDF (shared/fl-save-doc.js).

   flLenderPacket.util holds the plain helpers (no network) so the page and the node tests share them.
   flLenderPacket.mount(opts) wires the page: pass { document, ids? }.
   ════════════════════════════════════════════════════════════════ */
(function () {
  if (window.flLenderPacket) return;

  var NO_ANSWER = { ok: false, status: 0, data: null };

  function x(method, path) {
    var api = window.flApi;
    if (!api || typeof api.callX !== 'function') return Promise.resolve(NO_ANSWER);
    try {
      return Promise.resolve(api.callX(method, path)).then(function (r) {
        return r || NO_ANSWER;
      }, function () { return NO_ANSWER; });
    } catch (e) {
      return Promise.resolve(NO_ANSWER);
    }
  }
  function seg(v) { return encodeURIComponent(String(v == null ? '' : v)); }

  /* ── plain helpers ── */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(v) { var n = Number(v); return (v === null || v === undefined || v === '' || typeof v === 'boolean' || !isFinite(n)) ? null : n; }
  var NOT_RECORDED = 'not recorded';
  function money(v) {
    var n = num(v);
    if (n === null) return NOT_RECORDED;
    var neg = n < 0;
    return (neg ? '−$' : '$') + Math.round(Math.abs(n)).toLocaleString('en-US');
  }
  function signed(v) {
    var n = num(v);
    if (n === null) return NOT_RECORDED;
    return (n >= 0 ? '+' : '−') + '$' + Math.round(Math.abs(n)).toLocaleString('en-US');
  }
  function pct(v) { var n = num(v); return n === null ? NOT_RECORDED : (Math.round(n * 1000) / 10) + '%'; }
  // The company packet still grades loan-to-value on the standard bands (the server's
  // THRESHOLDS_NOT_YET_USED_BY lists lender_packet), not the account's own capital-rule
  // settings, so the words say "standard", never "your".
  var BAND_WORDS = { GREEN: 'at or under the standard target', YELLOW: 'over the standard target, under the standard ceiling', RED: 'over the standard ceiling', UNKNOWN: 'not known yet' };
  function ltvWords(ltv) {
    if (!ltv || ltv.status === 'UNKNOWN' || num(ltv.value) === null) return 'not known yet';
    return pct(ltv.value) + ' (' + (BAND_WORDS[ltv.status] || String(ltv.status || '').toLowerCase()) + ')';
  }
  function ltvFigure(ltv) { return ltvBandWords(ltv) ? pct(ltv.value) : 'not known yet'; }   // the figure alone, its band in small print
  function ltvBandWords(ltv) {
    if (!ltv || ltv.status === 'UNKNOWN' || num(ltv.value) === null) return '';
    return BAND_WORDS[ltv.status] || String(ltv.status || '').toLowerCase();
  }
  function list(names) {
    names = (names || []).filter(function (n) { return n !== null && n !== undefined && n !== ''; }).map(String);
    if (!names.length) return '';
    if (names.length === 1) return names[0];
    return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  }
  function det(loan, key) { var d = loan && loan.details; return (d && typeof d === 'object' && d[key] !== undefined && d[key] !== '') ? d[key] : null; }

  // The sentence for a refused read, per status. which = 'company' | 'property'.
  function refusal(res, which, authed) {
    var st = res && res.status;
    var detail = res && res.data && typeof res.data.detail === 'string' ? res.data.detail : '';
    if (st === 403) return "Your role can't see the books, so the lender packet is hidden. Ask the owner of this account for access to financial figures.";
    if (st === 404) {
      return which === 'property'
        ? "That property isn't in your account any more, or you can't see it."
        : 'No company figures yet. Add each company\'s value and loan balance first, and the packet builds from them.';
    }
    if (st === 503) return detail || 'This needs a database update that has not been applied yet.';
    if (st === 401 || st === 0) {
      return authed === false ? 'Sign in to the Command Center to build a lender packet from your records.'
        : "The lender packet couldn't be loaded right now. Reload to try again.";
    }
    return detail || "The lender packet couldn't be loaded right now. Reload to try again.";
  }

  function totalsSentence(t) {
    t = t || {};
    var inc = t.entities_included || [], exc = t.entities_excluded_unknown || [];
    var s = inc.length
      ? 'Totals cover ' + inc.length + (inc.length === 1 ? ' company' : ' companies') + ': ' + list(inc) + '.'
      : 'No company has both a value and a loan balance recorded, so there are no totals yet.';
    if (exc.length) s += ' Left out because a figure is missing: ' + list(exc) + '.';
    return s;
  }

  function planBlock(p) {
    if (p && p.plan) {
      var pl = p.plan;
      return '<div class="lp-plan" data-plan="active"><div class="section-label">BUSINESS PLAN</div>' +
        '<div style="font-weight:700">' + esc(pl.title || 'Business plan') + '</div>' +
        (pl.summary ? '<div class="small" style="margin-top:4px">' + esc(pl.summary) + '</div>' : '') +
        '<div class="small muted" style="margin-top:4px">The plan the owner marked as the one lenders see.</div></div>';
    }
    return '<div class="lp-plan" data-plan="none"><div class="section-label">BUSINESS PLAN</div>' +
      '<div class="small">No plan is marked as the one lenders see yet. Drafts are never put in a packet. ' +
      '<button class="xref" type="button" data-flopen="business-plan">Open Business Plan</button></div></div>';
  }

  function loanRows(loans) {
    return (loans || []).map(function (l) {
      var bal = det(l, 'current_balance');
      if (bal === null) bal = det(l, 'principal');
      var rate = det(l, 'rate');
      var rateCell = rate === null ? NOT_RECORDED : esc(String(rate)) + (num(rate) !== null ? '%' : '');
      return '<tr><td>' + esc(l.label || 'Loan') + '</td><td>' + esc(det(l, 'lender') || NOT_RECORDED) + '</td><td>' +
        (l.entity_code ? esc(l.entity_code) : '') + '</td><td>' + esc(money(bal)) + '</td><td>' + rateCell + '</td><td>' +
        esc(det(l, 'maturity') || det(l, 'maturity_date') || NOT_RECORDED) + '</td></tr>';
    }).join('');
  }
  function loansBlock(loans, emptyWords) {
    if (!loans || !loans.length) return '<div class="small muted" data-loans="none">' + esc(emptyWords) + '</div>';
    return '<table class="lp-table"><tr><th>LOAN</th><th>LENDER</th><th>COMPANY</th><th>BALANCE</th><th>RATE</th><th>MATURES</th></tr>' +
      loanRows(loans) + '</table>';
  }

  function companyHtml(p) {
    var t = (p && p.totals) || {};
    var rows = ((p && p.facts) || []).map(function (f) {
      return '<tr><td>' + esc(f.entity_code) + '</td><td>' + esc(f.door_count == null ? NOT_RECORDED : f.door_count) + '</td><td>' +
        esc(money(f.asset_value)) + '</td><td>' + esc(money(f.loan_balance)) + '</td><td>' + esc(ltvWords(f.ltv)) + '</td><td>' +
        esc(f.as_of_date || NOT_RECORDED) + '</td></tr>';
    }).join('');
    return '<div class="card lp-sheet" data-view="company">' +
      '<div class="section-label">' + (p && p.entity_code ? 'COMPANY · ' + esc(p.entity_code) : 'ALL YOUR COMPANIES') + '</div>' +
      '<div class="ruleg">' +
      '<div class="rule"><div class="rn">VALUE</div><div class="rv" data-total="value">' + esc(money(t.asset_value)) + '</div></div>' +
      '<div class="rule"><div class="rn">LOAN BALANCE</div><div class="rv" data-total="loans">' + esc(money(t.loan_balance)) + '</div></div>' +
      '<div class="rule"><div class="rn">LOAN-TO-VALUE</div><div class="rv" data-total="ltv">' + esc(ltvFigure(t.ltv)) + '</div><div class="rt">' + esc(ltvBandWords(t.ltv)) + '</div></div>' +
      '</div>' +
      '<div class="small" data-totals-line>' + esc(totalsSentence(t)) + '</div>' +
      '<table class="lp-table" style="margin-top:10px"><tr><th>COMPANY</th><th>DOORS</th><th>VALUE</th><th>LOAN BALANCE</th><th>LOAN-TO-VALUE</th><th>AS OF</th></tr>' + rows + '</table>' +
      '<div class="section-label" style="margin-top:14px">LOANS</div>' + loansBlock(p && p.loans, 'No loans recorded for these companies.') +
      planBlock(p) + '</div>';
  }

  function unknownSentence(list_) {
    if (!list_ || !list_.length) return '';
    return 'Not recorded yet: ' + list(list_) + '. Those figures stay blank rather than guessed.';
  }

  // The property file also hands back company loans that name no property (records made before
  // loans could be tied to one). They are not shown as secured by this property: they get their
  // own heading, so a lender never reads another house's mortgage as this one's.
  function loansSections(loans) {
    var mine = [], unnamed = [];
    (loans || []).forEach(function (l) { (l && l.property_id ? mine : unnamed).push(l); });
    var html = '<div class="section-label" style="margin-top:12px">LOANS ON THIS PROPERTY</div>' +
      '<div data-loans-on-property>' + loansBlock(mine, 'No loans recorded for this property.') + '</div>';
    if (unnamed.length) {
      html += '<div class="section-label" style="margin-top:12px">COMPANY LOANS WITH NO PROPERTY NAMED</div>' +
        '<div data-loans-unnamed><div class="small muted">These loans belong to the company but name no property, ' +
        'so they may not be secured by this property.</div>' + loansBlock(unnamed, '') + '</div>';
    }
    return html;
  }

  function propertyHtml(p) {
    p = p || {};
    var pr = p.property || {}, rehab = p.rehab || {}, rents = p.rents || {}, sc = p.scenarios || {};
    var facts = [pr.beds != null ? esc(pr.beds) + ' bed' : '', pr.baths != null ? esc(pr.baths) + ' bath' : '',
      pr.sqft != null ? esc(Number(pr.sqft).toLocaleString('en-US')) + ' sq ft' : '', pr.entity_code ? esc(pr.entity_code) : '']
      .filter(Boolean).join(' · ');
    var projects = (rehab.projects || []).map(function (r) {
      return '<tr><td>' + esc(r.name || 'Project') + '</td><td>' + esc(r.status || '') + '</td><td>' + esc(money(r.estimate)) +
        '</td><td>' + esc(money(r.billed)) + '</td></tr>';
    }).join('');
    var units = (rents.units || []).map(function (u) {
      return '<tr><td>' + esc(u.label || 'Door') + '</td><td>' + esc(u.status || '') + '</td><td>' + esc(money(u.market_rent)) +
        '</td><td>' + esc(u.lease_rent == null ? 'no active lease' : money(u.lease_rent)) + '</td></tr>';
    }).join('');
    var bands = (sc.bands || []).map(function (b) {
      return '<tr data-band="' + esc(b.ltv_pct) + '"><td>' + esc(b.ltv_pct) + '% loan-to-value</td><td>' + esc(money(b.loan_amount)) +
        '</td><td>' + esc(b.vs_all_in == null ? NOT_RECORDED : signed(b.vs_all_in)) + '</td></tr>';
    }).join('');
    var bandNote = sc.source === 'tile_settings'
      ? 'Bands from this tile\'s settings' + (sc.owner ? ' for ' + esc(sc.owner) : '') + '.'
      : 'Default bands (70% and 80%). Change them in this tile\'s settings.';
    var unk = unknownSentence(p.unknown);
    return '<div class="card lp-sheet" data-view="property">' +
      '<div style="font-size:17px;font-weight:700" data-prop-address>' + esc(pr.address || 'Property') + '</div>' +
      (facts ? '<div class="small muted">' + facts + '</div>' : '') +
      (unk ? '<div class="small lp-unknown" data-unknown>' + esc(unk) + '</div>' : '') +
      '<div class="ruleg" style="margin-top:10px">' +
      '<div class="rule"><div class="rn">PURCHASE</div><div class="rv" data-fig="purchase">' + esc(money(p.purchase && p.purchase.price)) + '</div></div>' +
      '<div class="rule"><div class="rn">REHAB (PLANNED)</div><div class="rv" data-fig="rehab">' + esc(money(rehab.estimate_total)) + '</div></div>' +
      '<div class="rule"><div class="rn">ALL-IN</div><div class="rv" data-fig="allin">' + esc(money(p.all_in && p.all_in.value)) + '</div></div>' +
      '<div class="rule"><div class="rn">VALUE NOW</div><div class="rv" data-fig="value">' + esc(money(p.value && p.value.market_value)) + '</div></div>' +
      '<div class="rule"><div class="rn">ASKING RENT / MO</div><div class="rv" data-fig="rent">' + esc(money(rents.projected_monthly)) + '</div></div>' +
      '<div class="rule"><div class="rn">LEASED RENT / MO</div><div class="rv" data-fig="leased">' + esc(rents.current_monthly == null ? 'no active lease' : money(rents.current_monthly)) + '</div></div>' +
      '</div>' +
      '<div class="section-label" style="margin-top:12px">REFINANCE · LOAN AT TODAY\'S VALUE</div>' +
      '<table class="lp-table"><tr><th>SCENARIO</th><th>LOAN AMOUNT</th><th>VS ALL-IN</th></tr>' + bands + '</table>' +
      '<div class="small muted" data-band-note>' + bandNote + '</div>' +
      '<div class="section-label" style="margin-top:12px">REHAB · RENOVATION PROJECTS</div>' +
      (rehab.available === false || !projects ? '' : '<table class="lp-table"><tr><th>PROJECT</th><th>STATUS</th><th>PLANNED</th><th>BILLED SO FAR</th></tr>' + projects + '</table>') +
      (rehab.note ? '<div class="small muted" data-rehab-note>' + esc(rehab.note) + '</div>' : '') +
      '<div class="section-label" style="margin-top:12px">RENT · DOORS</div>' +
      (units ? '<table class="lp-table"><tr><th>DOOR</th><th>STATUS</th><th>ASKING RENT</th><th>LEASE RENT</th></tr>' + units + '</table>' : '') +
      (rents.note ? '<div class="small muted">' + esc(rents.note) + '</div>' : '') +
      loansSections(p.loans) +
      '</div>';
  }

  /* ── the same packet as a document for Administration: every line the screen shows, nothing it does not ── */
  function docLoans(loans) {
    return root().table(['Loan', 'Lender', 'Company', 'Balance', 'Rate', 'Matures'], loans.map(function (l) {
      var bal = det(l, 'current_balance'), rate = det(l, 'rate');
      if (bal === null) bal = det(l, 'principal');
      return [l.label || 'Loan', det(l, 'lender') || NOT_RECORDED, l.entity_code || '', money(bal),
        rate === null ? NOT_RECORDED : rate + (num(rate) !== null ? '%' : ''), det(l, 'maturity') || det(l, 'maturity_date') || NOT_RECORDED];
    }));
  }
  function root() { return window.flSaveDoc; }
  function companyDoc(p) {
    p = p || {};
    var t = p.totals || {}, cell = root().cell, pl = p.plan;
    var body = ['## Totals', '- Value: ' + money(t.asset_value), '- Loan balance: ' + money(t.loan_balance), '- Loan-to-value: ' + ltvWords(t.ltv),
      '', cell(totalsSentence(t)), '', '## Companies',
      root().table(['Company', 'Doors', 'Value', 'Loan balance', 'Loan-to-value', 'As of'], (p.facts || []).map(function (f) {
        return [f.entity_code, f.door_count == null ? NOT_RECORDED : f.door_count, money(f.asset_value), money(f.loan_balance), ltvFigure(f.ltv), f.as_of_date || NOT_RECORDED];
      })), '', '## Loans', (p.loans || []).length ? docLoans(p.loans) : 'No loans recorded for these companies.'];
    if (pl) body.push('', '## Business plan', '**' + cell(pl.title || 'Business plan') + '**', '', cell(pl.summary));
    return { title: ('Lender packet, ' + cell(p.entity_code || 'all companies')).slice(0, 110), document_type: 'financial_report',
      entity_code: p.entity_code || null, body: body.join('\n') };
  }
  function propertyDoc(p) {
    p = p || {};
    var pr = p.property || {}, rehab = p.rehab || {}, rents = p.rents || {}, sc = p.scenarios || {}, cell = root().cell, mine = [], unnamed = [];
    (p.loans || []).forEach(function (l) { (l && l.property_id ? mine : unnamed).push(l); });
    var body = ['## Figures', root().table(['Figure', 'Amount'], [['Purchase', money(p.purchase && p.purchase.price)], ['Rehab (planned)', money(rehab.estimate_total)],
      ['All-in', money(p.all_in && p.all_in.value)], ['Value now', money(p.value && p.value.market_value)], ['Asking rent a month', money(rents.projected_monthly)],
      ['Leased rent a month', rents.current_monthly == null ? 'no active lease' : money(rents.current_monthly)]])];
    if ((p.unknown || []).length) body.push('', cell(unknownSentence(p.unknown)));
    body.push('', "## Refinance: loan at today's value", root().table(['Scenario', 'Loan amount', 'Against all-in'], (sc.bands || []).map(function (b) {
      return [b.ltv_pct + '% loan-to-value', money(b.loan_amount), b.vs_all_in == null ? NOT_RECORDED : signed(b.vs_all_in)];
    })));
    if ((rehab.projects || []).length) body.push('', '## Renovation projects', root().table(['Project', 'Status', 'Planned', 'Billed so far'],
      rehab.projects.map(function (r) { return [r.name || 'Project', r.status, money(r.estimate), money(r.billed)]; })));
    if (rehab.note) body.push('', cell(rehab.note));
    if ((rents.units || []).length) body.push('', '## Doors', root().table(['Door', 'Status', 'Asking rent', 'Lease rent'],
      rents.units.map(function (u) { return [u.label || 'Door', u.status, money(u.market_rent), u.lease_rent == null ? 'no active lease' : money(u.lease_rent)]; })));
    body.push('', '## Loans on this property', mine.length ? docLoans(mine) : 'No loans recorded for this property.');
    if (unnamed.length) body.push('', '## Company loans with no property named', 'These may not be secured by this property.', '', docLoans(unnamed));
    return { title: ('Lender packet, ' + cell(pr.address || 'property')).slice(0, 110), document_type: 'financial_report',
      target_type: 'property', target_id: String(pr.id), body: body.join('\n') };
  }

  var util = { companyDoc: companyDoc, propertyDoc: propertyDoc, esc: esc, num: num, money: money, signed: signed, pct: pct, ltvWords: ltvWords, list: list, refusal: refusal,
    totalsSentence: totalsSentence, planBlock: planBlock, companyHtml: companyHtml, propertyHtml: propertyHtml,
    unknownSentence: unknownSentence, loansSections: loansSections, NOT_RECORDED: NOT_RECORDED };

  /* ── settings saves ──
     The settings bar saves the refinance bands with flTileState.put and tells the page at once,
     without waiting for the save. The property packet reads the saved bands on the server, so it
     waits for any save of this tile's settings still on its way before asking (otherwise it could
     show the old bands as the saved ones). */
  var SETTINGS_KEY = 'tile_settings::lender-packet';
  var pendingSave = null;
  function watchSettingsSaves() {
    var ts = window.flTileState;
    if (!ts || typeof ts.put !== 'function' || ts.put.lpWatched) return;
    var orig = ts.put;
    var wrapped = function (key) {
      var r = orig.apply(ts, arguments);
      if (key === SETTINGS_KEY) {
        var done = Promise.resolve(r).then(function () {}, function () {});
        pendingSave = done;
        done.then(function () { if (pendingSave === done) pendingSave = null; });
      }
      return r;
    };
    wrapped.lpWatched = true;
    ts.put = wrapped;
  }
  function settingsSaved() { return pendingSave || Promise.resolve(); }

  /* ── the page ── */

  function mount(opts) {
    opts = opts || {};
    var doc = opts.document || window.document;
    function $(id) { return doc.getElementById(id); }
    function authed() { return !!(window.flApi && window.flApi.authed && window.flApi.authed()); }
    var state = { view: 'company', entity: '', property: '', seq: 0, shown: null };
    var owner = typeof opts.owner === 'function' ? opts.owner : function () { return null; };
    watchSettingsSaves();

    function say(html) { var out = $('lp-out'); if (out) out.innerHTML = html; }
    function sayRefusal(res, which) { say('<div class="card lp-refusal" data-refusal="' + esc(res && res.status) + '"><div class="small">' + esc(refusal(res, which, authed())) + '</div>' +
      (res && res.status === 404 && which === 'company' ? '<div style="margin-top:6px"><button class="xref" type="button" data-flopen="property-file">Open Property File</button> <button class="xref" type="button" data-flopen="portfolio-facts">Open Portfolio Facts</button></div>' : '') + '</div>'); }

    function load() {
      var my = ++state.seq;
      state.shown = null;                               // only what is on the screen can be saved
      var note = $('lp-savenote'); if (note) note.textContent = '';
      if (!authed()) { sayRefusal({ status: 0 }, state.view); return Promise.resolve(); }
      say('<div class="small muted">Building the packet from your records…</div>');
      var p;
      if (state.view === 'property') {
        if (!state.property) { say('<div class="small muted" data-pick-property>Pick a property to build its face sheet.</div>'); return Promise.resolve(); }
        p = settingsSaved().then(function () { return api.property(state.property, owner()); });
      } else {
        p = api.company(state.entity || null);
      }
      return p.then(function (res) {
        if (my !== state.seq) return;                   // a newer choice is already loading
        if (!res.ok) { sayRefusal(res, state.view); return; }
        say(state.view === 'property' ? propertyHtml(res.data) : companyHtml(res.data));
        state.shown = { view: state.view, data: res.data };
      });
    }

    function fillSelect(sel, items, first) {
      if (!sel) return;
      sel.innerHTML = '<option value="">' + esc(first) + '</option>' + items.map(function (it) {
        return '<option value="' + esc(it.value) + '">' + esc(it.label) + '</option>';
      }).join('');
    }

    function loadPickers() {
      if (!authed()) return Promise.resolve();
      var ents = x('GET', '/api/entities').then(function (r) {
        var rows = (r.ok && Array.isArray(r.data)) ? r.data : [];
        fillSelect($('lp-entity'), rows.filter(function (e) { return e && e.code; }).map(function (e) {
          return { value: e.code, label: e.name ? e.name + ' (' + e.code + ')' : e.code };
        }), 'All my companies');
      });
      var props = x('GET', '/api/properties').then(function (r) {
        var rows = (r.ok && Array.isArray(r.data)) ? r.data : [];
        fillSelect($('lp-property'), rows.filter(function (pp) { return pp && pp.id; }).map(function (pp) {
          return { value: pp.id, label: pp.address || 'Property' };
        }), rows.length ? 'Pick a property' : 'No properties yet');
      });
      return Promise.all([ents, props]);
    }

    function setView(v) {
      state.view = v === 'property' ? 'property' : 'company';
      var c = $('lp-pick-company'), pr = $('lp-pick-property');
      if (c) c.style.display = state.view === 'company' ? '' : 'none';
      if (pr) pr.style.display = state.view === 'property' ? '' : 'none';
      [['lp-tab-company', 'company'], ['lp-tab-property', 'property']].forEach(function (t) {
        var el = $(t[0]); if (el) { if (t[1] === state.view) el.classList.add('on'); else el.classList.remove('on'); }
      });
      return load();
    }

    function on(id, ev, fn) { var el = $(id); if (el) el.addEventListener(ev, fn); }
    on('lp-tab-company', 'click', function () { setView('company'); });
    on('lp-tab-property', 'click', function () { setView('property'); });
    on('lp-entity', 'change', function () { state.entity = $('lp-entity').value; load(); });
    on('lp-property', 'change', function () { state.property = $('lp-property').value; load(); });
    on('lp-print', 'click', function () { if (typeof window.print === 'function') window.print(); });
    on('lp-save', 'click', function () {
      var s = state.shown, note = $('lp-savenote');
      if (!s) { if (note) note.textContent = 'Nothing to save yet: no packet is on the screen.'; return; }
      window.flSaveDoc.save(s.view === 'property' ? propertyDoc(s.data) : companyDoc(s.data), { button: $('lp-save'), note: note });
    });
    doc.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('[data-flopen]') : null;
      if (!t) return;
      try { if (window.parent && window.parent !== window) window.parent.postMessage({ type: 'tcc:open-layer', layer: t.getAttribute('data-flopen') }, window.location.origin); } catch (err) {}
    });

    // the first packet loads at once, beside the pickers: chaining it on them would make it wait,
    // and would undo a tab the person picked while the pickers were still answering
    var ready = Promise.all([loadPickers(), setView(state.view)]);
    return { ready: ready, reload: load, setView: setView, state: state };
  }

  var api = {
    company: function (code) { return x('GET', '/api/lender-packet' + (code ? '?entity_code=' + seg(code) : '')); },
    property: function (id, owner) {
      return x('GET', '/api/lender-packet/property/' + seg(id) + (owner ? '?owner=' + seg(owner) : ''));
    },
  };

  window.flLenderPacket = { company: api.company, property: api.property, util: util, mount: mount };
})();
