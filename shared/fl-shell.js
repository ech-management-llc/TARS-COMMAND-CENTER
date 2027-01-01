/* fl-shell.js — the board's frame: the side menu (a bottom bar on a phone), one area at a time, and
   the money gauges and charts on Home, Financial and Portfolio. app.js hands it the figures the board
   already read (TCC.shellData) and calls paint() after each draw; it asks the server for nothing.
   A figure nobody could measure is a dash on an empty dial, never a guess. */
(function () {
  'use strict';
  var KEY = 'fl_area', HOME = ['brief', 'overview'];
  var DOT = { market: '#c77700', portfolio: '#0c8f63', financial: '#2563c9', build: '#0a8290', legal: '#a5801c', it: '#c02672', admin: '#7b8b9a' };
  var cur = null, last = '';

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function num(v) { return typeof v === 'number' && isFinite(v); }
  function money(v) {
    var a = Math.abs(v), s = v < 0 ? '-$' : '$';
    return a >= 1e6 ? s + (a / 1e6).toFixed(2) + 'M' : a >= 1000 ? s + (a / 1000).toFixed(1) + 'K' : s + Math.round(a);
  }
  function el(id) { return document.getElementById(id); }
  function area() {
    if (cur === null) { try { cur = sessionStorage.getItem(KEY) || 'home'; } catch (e) { cur = 'home'; } }
    return cur;
  }

  // ── the gauges (pure: figures in, a dial out) ──
  function dial(part, mark) {
    function at(p, r) { var a = Math.PI * (1 - p); return (60 + r * Math.cos(a)).toFixed(1) + ' ' + (58 - r * Math.sin(a)).toFixed(1); }
    function arc(p, cls) { return '<path class="' + cls + '" d="M14 58A46 46 0 0 1 ' + at(p, 46) + '"/>'; }
    return '<svg viewBox="0 0 120 66" aria-hidden="true">' + arc(1, 'g-track') + (num(part) && part > 0.01 ? arc(Math.min(part, 1), 'g-fill') : '') +
      (num(mark) ? '<path class="g-goal" d="M' + at(mark, 38) + 'L' + at(mark, 54) + '"/>' : '') + '</svg>';
  }
  function gaugeList(d) {
    var r = d.rules || {}, out = [], rent = d.rent, known = d.figures === 'ok';
    function rule(k) { return r[k] || {}; }
    function words(x, good) {
      return x.status === 'RED' ? 'Needs action: ' + good : x.status === 'YELLOW' ? 'Worth a look: ' + good : 'On track: ' + good;
    }
    function none() { return d.figures === 'refused' ? 'Not shared with you' : known ? 'Not enough figures yet' : d.figures === 'down' ? 'Couldn’t read this just now' : 'Checking…'; }
    if (d.rentShown) {
      var ok = rent && num(rent.units_total) && rent.units_total > 0 && num(rent.units_occupied), empty = ok ? rent.units_total - rent.units_occupied : 0;
      out.push({ t: 'Doors rented', open: 'rent-roll', big: ok ? rent.units_occupied + ' of ' + rent.units_total : '—', part: ok ? rent.units_occupied / rent.units_total : null,
        sub: ok ? (empty ? empty + (empty === 1 ? ' door' : ' doors') + ' empty' : 'Every door is rented') : rent === null ? 'Checking…' : 'No doors entered yet' });
    }
    if (!d.rulesShown) return out;
    var c = rule('liquidity'), s = rule('dscr'), l = rule('ltv');
    out.push({ t: 'Cash on hand', open: 'capital-rules', big: num(c.value) ? money(c.value) : '—', part: num(c.value) && c.threshold ? c.value / c.threshold : null,
      red: c.status === 'RED', sub: num(c.value) ? words(c, 'goal ' + money(c.threshold)) : none() });
    out.push({ t: 'Loan coverage', open: 'capital-rules', big: num(s.value) ? s.value.toFixed(2) : '—', part: num(s.value) && s.threshold ? s.value / (2 * s.threshold) : null, mark: num(s.value) ? 0.5 : null,
      red: s.status === 'RED', sub: num(s.value) ? words(s, 'goal ' + s.threshold) : none() });
    out.push({ t: 'Debt to value', open: 'capital-rules', big: num(l.value) ? Math.round(l.value * 100) + '%' : '—', part: num(l.value) ? l.value : null, mark: num(l.value) ? l.threshold : null,
      red: l.status === 'RED', sub: num(l.value) ? words(l, 'limit ' + Math.round(l.threshold * 100) + '%') : none() });
    return out;
  }
  function gauge(g) {
    return '<button type="button" class="card-x gauge' + (g.red ? ' needs' : '') + '" data-tile="' + g.open + '"><b>' + esc(g.t) + '</b>' + dial(g.part, g.mark) +
      '<strong>' + esc(g.big) + '</strong><span>' + (g.red ? '! ' : '') + esc(g.sub) + '</span></button>';
  }

  // ── the charts ──
  function key(a, b) { return '<div class="key"><span><i class="k1"></i>' + a + '</span><span><i class="k2"></i>' + b + '</span></div>'; }
  function weeks(trend) {
    return (Array.isArray(trend) ? trend : []).filter(function (w) { return w && num(w.revenue) && num(w.noi); })
      .map(function (w) { return { day: String(w.week_of).slice(0, 10), i: w.revenue, o: w.revenue - w.noi }; });
  }
  function shortDay(d) { return new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); }
  function moneyChart(d) {
    var w = weeks(d.trend), top = 0, kept = 0, H = 170, B = 148, L = 40, W = 560;
    w.forEach(function (x) { top = Math.max(top, x.i, x.o); kept += x.i - x.o; });
    var head = '<section class="card-x"><h3>Money in and out</h3>';
    if (!w.length || !top) return head + '<p class="soft">' + (d.figures === 'refused' ? 'Not shared with your account.' : d.figures === 'ok' ? 'No bank activity in the last 12 weeks. Link a bank to see this.' : d.figures === 'down' ? 'Couldn’t read this just now.' : 'Checking…') + '</p></section>';
    var mag = Math.pow(10, Math.floor(Math.log(top) / Math.LN10)), step = [0.25, 0.5, 1, 2.5].map(function (m) { return m * mag; }).find(function (v) { return top / v <= 4; }) || mag * 2.5;
    var max = Math.ceil(top / step) * step, slot = (W - L) / w.length, bw = Math.min(16, (slot - 6) / 2), grid = '', bars = '';
    function y(v) { return Math.max(0, v) / max * (B - 10); }
    for (var v = 0; v <= max + 1e-6; v += step) grid += '<line x1="' + L + '" x2="' + W + '" y1="' + (B - y(v)) + '" y2="' + (B - y(v)) + '" class="c-grid"/><text x="0" y="' + (B - y(v) + 4) + '">' + money(v).replace('.0K', 'K') + '</text>';
    function bar(x, v, c) { var h = y(v), r = Math.min(4, h, bw / 2); return h ? '<path class="' + c + '" d="M' + x + ' ' + B + 'v' + -(h - r) + 'q0-' + r + ' ' + r + '-' + r + 'h' + (bw - 2 * r) + 'q' + r + ' 0 ' + r + ' ' + r + 'v' + (h - r) + 'z"/>' : ''; }
    w.forEach(function (x, i) {
      var at = L + i * slot + (slot - 2 * bw - 2) / 2;
      bars += '<g><title>Week ending ' + esc(shortDay(x.day)) + ': ' + money(x.i) + ' in, ' + money(x.o) + ' out</title><rect x="' + (L + i * slot) + '" y="0" width="' + slot + '" height="' + H + '" fill="transparent"/>' +
        bar(at, x.i, 'c1') + bar(at + bw + 2, x.o, 'c2') + (i % 3 === 0 ? '<text x="' + (L + i * slot + 2) + '" y="' + (H - 5) + '">' + esc(shortDay(x.day)) + '</text>' : '') + '</g>';
    });
    return head + '<p class="soft">' + (kept < 0 ? money(-kept) + ' more went out than came in' : 'You kept ' + money(kept)) + ' over ' + w.length + ' weeks, before loan payments.</p>' + key('In', 'Out') +
      '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Money in and out each week. The same numbers are in the table below.">' + grid + bars + '</svg>' +
      '<details><summary>Show the numbers</summary><table><tr><th>Week ending</th><th>In</th><th>Out</th><th>Kept</th></tr>' +
      w.map(function (x) { return '<tr><td>' + esc(shortDay(x.day)) + '</td><td>' + money(x.i) + '</td><td>' + money(x.o) + '</td><td>' + money(x.i - x.o) + '</td></tr>'; }).join('') + '</table></details></section>';
  }
  function ownChart(d) {
    var all = Array.isArray(d.facts) ? d.facts : [];
    var full = all.filter(function (f) { return f && num(f.asset_value) && f.asset_value > 0 && num(f.loan_balance); });
    var head = '<section class="card-x"><h3>What you own and owe</h3>';
    if (!full.length) return head + '<p class="soft">' + (d.factsState === 'refused' ? 'Not shared with your account.' : d.factsState === 'pending' ? 'Checking…' : d.factsState === 'ok' ? 'Enter each company’s value and loan balance in Portfolio Facts to see this.' : 'Couldn’t read this just now.') + '</p></section>';
    function row(name, v, o) {
      var yours = v - o, share = Math.max(0, Math.min(1, yours / v));
      return '<div class="pos"><div><b>' + esc(name) + '</b><span>' + (yours < 0 ? money(o) + ' owed, ' + money(-yours) + ' more than its value' : money(yours) + ' yours, ' + money(o) + ' owed') + '</span></div><div class="split" aria-hidden="true">' +
        (share > 0 ? '<i class="k1" style="width:' + (share * 100).toFixed(1) + '%"></i>' : '') + (share < 1 ? '<i class="k2" style="flex:1"></i>' : '') + '</div></div>';
    }
    var v = 0, o = 0; full.forEach(function (f) { v += f.asset_value; o += f.loan_balance; });
    var big = full.slice().sort(function (a, b) { return b.asset_value - a.asset_value; }), missing = all.length - full.length;
    return head + '<p class="soft">' + (v >= o ? money(v - o) + ' is yours out of ' + money(v) + '.' : 'You owe ' + money(o) + ' on ' + money(v) + ' of property.') + (missing ? ' ' + missing + (missing === 1 ? ' company is' : ' companies are') + ' missing a figure and not counted.' : '') + '</p>' + key('Yours', 'Owed') +
      big.slice(0, 4).map(function (f) { return row(f.entity_name || f.entity_code, f.asset_value, f.loan_balance); }).join('') + (full.length > 1 ? row('Everything', v, o) : '') +
      (big.length > 4 ? '<p class="soft">The four largest are shown. Everything counts all ' + big.length + '.</p>' : '') + '</section>';
  }
  function dash(d, id) {
    var h = '', g = gaugeList(d), charts = (d.rulesShown ? moneyChart(d) : '') + (d.factsShown ? ownChart(d) : '');
    if (id === 'areas') return '<h1 class="view-h">All areas</h1><div class="areas">' + d.groups.map(function (a) {
      return '<button type="button" class="art' + (a.needs ? ' needs' : '') + '" data-area="' + esc(a.id) + '"><div class="nm">' + esc(a.label) + '</div><div class="ds">' + esc(a.lead || '') + '</div><div class="ds cfig">' + (a.needs ? '! ' + a.needs + (a.needs === 1 ? ' tile needs' : ' tiles need') + ' action' : a.open ? 'Nothing needs action' : 'Not set up yet') + '</div></button>';
    }).join('') + '</div>';
    if (id === 'portfolio') g = g.slice(0, d.rentShown ? 1 : 0), charts = d.factsShown ? ownChart(d) : '';
    else if (id !== 'home' && id !== 'financial') return '';
    if (g.length) h += '<div class="gauges">' + g.map(gauge).join('') + '</div>';
    if (charts) h += '<div class="charts">' + charts + '</div>';
    return h;
  }

  function navHtml(d, id) {
    return '<b class="side-name">Foundation Layer</b>' + [{ id: 'home', label: 'Home', needs: d.homeNeeds || 0 }].concat(d.groups).map(function (a) {
      return '<button type="button" data-area="' + esc(a.id) + '"' + (a.id === id ? ' aria-current="page"' : '') + '><span class="dot" style="background:' + (DOT[a.id] || '#35c295') + '"></span>' + esc(a.label) +
        (a.needs ? '<i aria-label="' + a.needs + ' need action">' + a.needs + '</i>' : '') + '</button>';
    }).join('');
  }
  function dockHtml(d, id) {
    return '<button type="button" data-area="home"' + (id === 'home' ? ' aria-current="page"' : '') + '>Home</button><button type="button" data-area="areas"' + (id !== 'home' ? ' aria-current="page"' : '') + '>Areas</button>' +
      '<button type="button" data-chat>Ask TARS</button>' + (d.calendar ? '<button type="button" data-tile="calendar">Calendar</button>' : '') + (d.papers ? '<button type="button" data-tile="document-navigator">Papers</button>' : '');
  }
  function put(host, html) { if (host && host.__html !== html) { host.innerHTML = html; host.__html = html; return true; } return false; }

  // Draws the frame. Redrawn only where something changed, so a late figure never takes the focus away.
  function paint() {
    var T = window.TCC, d = T && T.shellData ? T.shellData() : null, body = document.body;
    if (!d || !el('side')) return;
    body.classList.toggle('shell', d.on);
    if (!d.on) { el('side').hidden = el('dock').hidden = true; put(el('dash'), ''); return; }
    var id = area();
    if (id !== 'home' && id !== 'areas' && !d.groups.some(function (g) { return g.id === id; })) id = 'home';
    el('side').hidden = el('dock').hidden = false;
    put(el('side'), navHtml(d, id)); put(el('dock'), dockHtml(d, id)); put(el('dash'), dash(d, id));
    document.querySelectorAll('#home .grp').forEach(function (s) {
      var g = s.getAttribute('data-group');
      s.hidden = id === 'home' ? HOME.indexOf(g) < 0 : g !== id;
    });
    body.setAttribute('data-view', id);
    if (T.bindTiles) T.bindTiles();
  }
  function show(id) {
    cur = id; try { sessionStorage.setItem(KEY, id); } catch (e) {}
    var sec = document.querySelector('#home .grp.collapsed[data-group="' + id + '"] .grp-toggle');
    if (sec) sec.click();                                  // an area picked from the menu is always open
    if (window.TCC && TCC.paintShell) TCC.paintShell(); else paint();   // the chat column follows the area
    window.scrollTo(0, 0);
    var m = el('home'); if (m && m.focus) m.focus({ preventScroll: true });
  }
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-area]') : null;
    if (b && b.tagName === 'BUTTON') show(b.getAttribute('data-area'));
    else if (e.target && e.target.closest && e.target.closest('[data-chat]') && window.Agents) Agents.openGlobal();
  });

  // "Goes with this": where a person usually heads next from each tile.
  var NEXT = { 'rent-roll': ['tenant-screening', 'legal', 'document-navigator'], 'vendors-payables': ['vendors-professionals', 'accounts-banking', 'financials'],
    entities: ['sign', 'taxes', 'sensitive-documents'], maintenance: ['vendors-professionals', 'vendors-payables', 'construction-files'], 'deal-finder': ['deal-analyzer', 'deal-screener'],
    'deal-analyzer': ['deal-screener', 'loans-lenders'], 'deal-screener': ['lender-packet', 'legal'], 'lender-packet': ['loans-lenders', 'financials', 'business-plan'],
    'property-file': ['rent-roll', 'insurance', 'document-navigator'], 'build-renovate': ['construction-files', 'reserves-capex', 'compliance'],
    'website-it': ['social-accounts', 'property-file', 'connections'], 'social-accounts': ['website-it', 'employees'], 'loans-lenders': ['lender-packet', 'document-navigator', 'financials'],
    'capital-rules': ['watchlist', 'portfolio-facts', 'financials'] };
  function related(l, layers) {
    var open = layers.filter(function (x) { return x.drilldown && x.id !== l.id; });
    var ids = NEXT[l.id] || open.filter(function (x) { return x.group === l.group; }).slice(0, 3).map(function (x) { return x.id; });
    return ids.map(function (i) { return open.find(function (x) { return x.id === i; }); }).filter(Boolean);
  }
  window.flShell = { paint: paint, show: show, area: area, related: related, gaugeList: gaugeList, moneyChart: moneyChart, ownChart: ownChart };
})();
