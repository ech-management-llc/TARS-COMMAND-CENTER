/* ════════════════════════════════════════════════════════════════
   candidates.js — the Deal Finder's CANDIDATES card (W5-13).

   Lists the listings the account's connected listing source found for the person's saved buy box
   (GET /api/deal-candidates), lets the person send one to Your deals (POST /{id}/send: a real deal
   made by the deals route's own rules), dismiss it or restore it (PATCH /{id}), and runs Find
   listings (POST /api/deal-candidates/search). Nothing is scraped and nothing is made up: with no
   listing source connected the card keeps the honest "not connected" words, and there are no
   sample rows anywhere.

   Every call goes through flApi.callX (the status-carrying call). Every value reaches the page
   through esc() or textContent; there are no inline handlers (one delegated listener reads
   data-act / data-id and finds the row in the list it loaded, never in page text).

   Usage (after fl-api.js, fl-state.js, fl-api-deals.js and fl-deals-list.js):
     var C = FLCandidates.mount({ host: '#df-candidates', company: function(){ return 'RG1' or null; },
                                  onSent: function(deal){ ... }, findTag: '#df-find .df-tag' });
     C.reload();  C.state();  C.find(buyBox) -> Promise<{ kind, text }>
   ════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.FLCandidates) return;

  var PATH = '/api/deal-candidates';
  var CHIPS = [['new', 'New'], ['dismissed', 'Dismissed'], ['sent', 'In your deals']];
  var T = {
    signedOut: 'Sign in to see listings Scout found for your buy box',
    notProvisioned: 'Listing search needs a database update that has not been applied yet',
    notConnected: 'No candidates yet. Connect a listing source or enter one by hand.',
    notConnectedNote: 'Listing search is not connected yet, so nothing is shown here. Use Enter a property by hand above to start a deal.',
    emptyNew: 'No matches for your buy box yet',
    emptyDismissed: 'Nothing dismissed.',
    emptySent: 'Nothing sent to Your deals yet.',
    loading: 'Loading listings…',
    findOff: 'Listing search is not connected yet, so nothing was searched and no listings are shown. ' +
      'Your buy box is saved. When a listing source is connected, Scout will search it with this buy box and show real matches ' +
      'here, each with a link and the date it was found. For now, enter a property by hand.',
    rate: 'Searched recently; try again in a while',
    noAccess: 'Listings are not available to this account.',
    sentNoDeal: 'Sent, but no deal was made. Restore it to try again.',
    failed: 'The listing source did not answer, so nothing was changed. Try again later.'
  };
  var PROVIDERS = { rentcast: 'RentCast' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function signedIn() { return !!(window.flApi && flApi.authed && flApi.authed()); }
  function api() { return (window.flApi && flApi.callX) ? flApi : null; }
  function detail(r) {
    var d = r && r.data && r.data.detail;
    return (typeof d === 'string' && d) ? d : '';
  }
  function sentence(s) {
    s = String(s || '').trim();
    if (!s) return s;
    s = s.charAt(0).toUpperCase() + s.slice(1);
    return /[.!?]$/.test(s) ? s : s + '.';
  }
  function money(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '';
    return '$' + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function num(n) { return (typeof n === 'number' && isFinite(n)) ? String(n) : ''; }
  function day(iso) { var s = String(iso || ''); return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : ''; }
  // A link only for a real https address (compared by the parsed protocol, never by text).
  function safeUrl(u) {
    if (typeof u !== 'string' || !u) return null;
    try { var p = new URL(u); return p.protocol === 'https:' ? p.href : null; } catch (e) { return null; }
  }
  function providerName(key) { var k = String(key || ''); return PROVIDERS[k] || k; }

  function facts(c) {
    var bits = [];
    if (money(c.listed_price)) bits.push(money(c.listed_price));
    var bb = [];
    if (num(c.beds)) bb.push(num(c.beds) + ' bd');
    if (num(c.baths)) bb.push(num(c.baths) + ' ba');
    if (num(c.sqft)) bb.push(num(c.sqft) + ' sq ft');
    if (bb.length) bits.push(bb.join(' / '));
    return bits.join(' · ');
  }

  function rowHtml(c) {
    var id = esc(c.id);
    var meta = [providerName(c.source)];
    if (day(c.first_seen_at)) meta.push('found ' + day(c.first_seen_at));
    var html = '<div class="dfc-row" data-row="' + id + '">' +
      '<div class="dfc-addr">' + esc(c.address) + '</div>' +
      '<div class="dfc-facts">' + esc(facts(c)) + '</div>' +
      '<div class="dfc-meta">' + esc(meta.join(' · ')) +
      (c.maybe_off_market ? ' · <span class="dfc-warn">may be off the market</span>' : '') + '</div>';
    var url = safeUrl(c.source_url);
    if (url) html += '<a class="dfc-link" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">See the listing</a>';
    html += '<div class="dfc-acts">';
    if (c.in_deals_deal_id) {
      html += '<span class="dfc-note">Already in Your deals</span>' +
        '<button type="button" class="df-btn ghost dfc-btn" data-act="open" data-id="' + id + '">Open</button>';
    } else if (c.status === 'sent' && c.deal_id) {
      html += '<span class="dfc-note">Sent to Your deals</span>';
    } else if (c.status === 'sent') {
      // A send that was cut off before its deal was made: the server lets it be restored.
      html += '<span class="dfc-note">' + esc(T.sentNoDeal) + '</span>' +
        '<button type="button" class="df-btn ghost dfc-btn" data-act="restore" data-id="' + id + '">Restore</button>';
    } else {
      html += '<button type="button" class="df-btn primary dfc-btn" data-act="send" data-id="' + id + '">Send to Your deals</button>';
      html += c.status === 'dismissed'
        ? '<button type="button" class="df-btn ghost dfc-btn" data-act="restore" data-id="' + id + '">Restore</button>'
        : '<button type="button" class="df-btn ghost dfc-btn" data-act="dismiss" data-id="' + id + '">Dismiss</button>';
    }
    return html + '</div></div>';
  }

  var cssDone = false;
  function injectCss() {
    if (cssDone || !document.head || !document.createElement) return;
    cssDone = true;
    var st = document.createElement('style');
    st.textContent =
      '.dfc-chips{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 8px}' +
      '.dfc-chip{cursor:pointer;font:inherit;font-size:11px;font-weight:700;border-radius:999px;padding:4px 10px;border:1px solid var(--line,#2a2d3a);background:transparent;color:inherit}' +
      '.dfc-chip.on{background:var(--accent,#8b7ff0);color:#10121a;border-color:var(--accent,#8b7ff0)}' +
      '.dfc-row{border-top:1px solid var(--line,#2a2d3a);padding:8px 0}' +
      '.dfc-addr{font-weight:700;font-size:13px}.dfc-facts,.dfc-meta{font-size:12px;color:var(--mut,#9aa3b2)}' +
      '.dfc-warn{color:var(--yellow,#f59e0b)}.dfc-link{font-size:12px}.dfc-acts{display:flex;gap:8px;align-items:center;margin-top:6px}' +
      '.dfc-btn{padding:5px 10px;font-size:12px}.dfc-note{font-size:12px;color:var(--mut,#9aa3b2)}' +
      '.dfc-msg{font-size:13px;line-height:1.5}.dfc-dim{font-size:11px;color:var(--dim);margin-top:8px}.dfc-status{font-size:12px;margin-top:6px}';
    document.head.appendChild(st);
  }

  function mount(opts) {
    opts = opts || {};
    var host = typeof opts.host === 'string' ? document.querySelector(opts.host) : opts.host;
    var S = { status: 'new', list: [], body: null, view: 'idle', note: '', err: '' };
    if (!host) return null;
    injectCss();

    function setTag(connected) {
      var tag = opts.findTag ? document.querySelector(opts.findTag) : null;
      if (tag) tag.style.display = connected ? 'none' : '';
    }
    function message(text, dim) {
      host.innerHTML = '<div class="dfc-msg">' + esc(text) + '</div>' + (dim ? '<div class="dfc-dim">' + esc(dim) + '</div>' : '');
    }
    function render() {
      var b = S.body || {};
      if (S.view === 'signedout') return message(T.signedOut);
      if (S.view === 'loading') return message(T.loading);
      if (S.view === 'error') return message(S.err);
      if (b.provisioned === false) return message(T.notProvisioned);
      var counts = b.counts || {};
      if (b.connected === false && !S.list.length && !(counts.new || counts.sent || counts.dismissed)) {
        return message(T.notConnected, T.notConnectedNote);
      }
      var chips = '<div class="dfc-chips">' + CHIPS.map(function (c) {
        var n = typeof counts[c[0]] === 'number' ? ' (' + counts[c[0]] + ')' : '';
        return '<button type="button" class="dfc-chip' + (S.status === c[0] ? ' on' : '') + '" data-chip="' + c[0] + '">' + esc(c[1] + n) + '</button>';
      }).join('') + '</div>';
      var rows = S.list.length ? S.list.map(rowHtml).join('')
        : '<div class="dfc-msg">' + esc(S.status === 'new' ? T.emptyNew : S.status === 'dismissed' ? T.emptyDismissed : T.emptySent) + '</div>';
      var foot = b.connected === false ? '<div class="dfc-dim">' + esc(T.notConnectedNote) + '</div>' : '';
      host.innerHTML = chips + rows + foot + '<div class="dfc-status" role="status"></div>';
      if (S.note) say(S.note);
    }
    function say(text) {
      S.note = text || '';
      var el = host.querySelector('.dfc-status');
      if (el) el.textContent = S.note;
    }

    function load() {
      if (!signedIn() || !api()) { S.view = 'signedout'; S.list = []; S.body = null; render(); return Promise.resolve(null); }
      S.view = 'loading'; render();
      return flApi.callX('GET', PATH + '?status=' + encodeURIComponent(S.status) + '&limit=50').then(function (r) {
        if (r && r.ok && r.data) {
          S.body = r.data; S.view = 'list';
          S.list = Array.isArray(r.data.candidates) ? r.data.candidates : [];
          setTag(r.data.connected === true);
        } else if (r && r.status === 403) {
          // Not an outage: this account cannot have a candidate list (no company, or disabled).
          S.body = null; S.list = []; S.view = 'error';
          S.err = sentence(detail(r)) || T.noAccess;
        } else {
          S.body = null; S.list = []; S.view = 'error';
          S.err = detail(r) ? 'Listings could not be loaded: ' + sentence(detail(r)) : 'Listings could not be loaded just now.';
        }
        S.note = '';
        render();
        return r;
      });
    }

    function byId(id) {
      for (var i = 0; i < S.list.length; i++) { if (String(S.list[i].id) === String(id)) return S.list[i]; }
      return null;
    }

    function send(c) {
      var code = typeof opts.company === 'function' ? opts.company() : null;
      var body = code ? { entity_code: String(code) } : {};
      say('Sending to Your deals…');
      return flApi.callX('POST', PATH + '/' + encodeURIComponent(c.id) + '/send', body).then(function (r) {
        if (r && r.ok && r.data && r.data.deal) {
          var deal = r.data.deal;
          return load().then(function () {
            say('Sent to Your deals.');
            if (typeof opts.onSent === 'function') opts.onSent(deal);
            return r;
          });
        }
        say('Not sent. ' + (sentence(detail(r)) || 'It could not be sent just now.'));
        return r;
      });
    }
    function setStatus(c, to) {
      return flApi.callX('PATCH', PATH + '/' + encodeURIComponent(c.id), { status: to }).then(function (r) {
        if (r && r.ok) return load();
        say((to === 'dismissed' ? 'Not dismissed. ' : 'Not restored. ') + (sentence(detail(r)) || 'Try again in a moment.'));
        return r;
      });
    }
    function openDeal(c) {
      var id = c.in_deals_deal_id;
      if (!id || !(window.FLDealsList && FLDealsList.openByStage)) return Promise.resolve(null);
      if (window.flDeals && flDeals.getX) {
        return flDeals.getX(id).then(function (r) {
          return FLDealsList.openByStage((r && r.ok && r.data) ? r.data : { id: id, stage: 'finder' });
        });
      }
      return Promise.resolve(FLDealsList.openByStage({ id: id, stage: 'finder' }));
    }

    host.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('[data-chip],[data-act]') : null;
      if (!t || !host.contains(t)) return;
      var chip = t.getAttribute('data-chip');
      if (chip) {
        for (var i = 0; i < CHIPS.length; i++) {
          if (CHIPS[i][0] === chip) { S.status = chip; S.note = ''; load(); }
        }
        return;
      }
      var c = byId(t.getAttribute('data-id'));
      if (!c) return;
      var act = t.getAttribute('data-act');
      if (act === 'send') send(c);
      else if (act === 'dismiss') setStatus(c, 'dismissed');
      else if (act === 'restore') setStatus(c, 'new');
      else if (act === 'open') openDeal(c);
    });

    // Find listings. Signed out: today's honest words, no request. Signed in: the buy box is saved
    // to the account first, then the search runs; every refusal is plain words.
    function find(box) {
      if (!signedIn() || !api()) return Promise.resolve({ kind: 'off', text: T.findOff });
      var saved = Promise.resolve();
      if (window.FLState) {
        if (box && FLState.saveNow) saved = FLState.saveNow('buybox', 'fl_buybox_v1', box).catch(function () {});
        else if (FLState.flush) FLState.flush();
      }
      return saved.then(function () {
        return flApi.callX('POST', PATH + '/search');
      }).then(function (r) {
        if (r && r.ok && r.data) {
          var d = r.data;
          if (d.status !== 'ok') return { kind: 'err', text: T.failed };
          return load().then(function () {
            return { kind: 'ok', text: 'Searched: ' + (d.fetched || 0) + ' found, ' + (d.matched || 0) +
              ' match your buy box (' + (d.inserted || 0) + ' new, ' + (d.updated || 0) + ' seen before).' };
          });
        }
        var st = r ? r.status : 0;
        if (st === 503) {
          var w = detail(r);
          return { kind: 'off', text: w ? sentence(w) + ' Nothing was searched and no listings are shown. ' +
            'Your buy box is saved. For now, enter a property by hand.' : T.findOff };
        }
        if (st === 422) return { kind: 'err', text: sentence(detail(r)) || 'The search could not run with this buy box.' };
        if (st === 429) return { kind: 'err', text: T.rate };
        return { kind: 'err', text: sentence(detail(r)) || 'The search could not run just now. Try again in a moment.' };
      });
    }

    load();
    return { reload: load, find: find, state: function () { return { status: S.status, view: S.view, list: S.list.slice(), body: S.body }; } };
  }

  window.FLCandidates = { mount: mount, util: { esc: esc, safeUrl: safeUrl, facts: facts, sentence: sentence }, TEXT: T };
})();
