#!/usr/bin/env node
/* tests/w2_16_brief.test.js — W2-16: the Daily Brief router reads GET /api/brief, never a sample file.

   shared/fl-brief-router.js runs in a vm window with a fake flApi (no network). Pinned here:
     1. signed out -> an empty brief, no API call, no fetch of anything;
     2. signed in -> exactly one GET /api/brief, with the browser's own day as as_of and the
        Maintenance approval knob as wo_approval;
     3. the server items map onto the unchanged {attn, brief} contract: red to Needs-Attention with
        emergencies on top, amber to Today's Brief, leads resolved, unknown tiles dropped;
     4. emergency Text/Email links come from the item's contacts (device sms:/mailto: only), and a
        malformed phone or email never reaches a link;
     5. per-feed status comes through; a refused or failed call is empty and names itself;
     6. no brief path in the board fetches data/STUB_DEADLINES.json (or the other brief stubs).

   Plain node, no dependencies:   node tests/w2_16_brief.test.js      (exit 1 on any failure) */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-brief-router.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ')'); }
function section(t) { console.log(t); }

class FakeStorage {
  constructor(init) { this.m = new Map(Object.entries(init || {})); }
  get length() { return this.m.size; }
  key(i) { return Array.from(this.m.keys())[i] || null; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}

function load(opts) {
  opts = opts || {};
  const calls = [], fetches = [];
  const win = {
    localStorage: new FakeStorage(opts.storage),
    console,
    fetch(u) { fetches.push(String(u)); return Promise.reject(new Error('no fetch in this test')); },
  };
  if (opts.api !== false) {
    win.flApi = {
      authed: () => !!opts.authed,
      callX(method, p) { calls.push(method + ' ' + p); return Promise.resolve((opts.answer || (() => ({ ok: false, status: 503, data: null })))(method, p)); },
    };
  }
  if (opts.suffix) win.FLState = { suffix: () => opts.suffix };
  // A fixed local clock: 8 pm on 4 Dec 2026 in the browser's own zone. In the US that is already
  // 5 Dec in UTC, which is the day the server would otherwise use.
  const RealDate = Date;
  const NOW = new RealDate(2026, 11, 4, 20, 0, 0);
  win.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(NOW.getTime()); } };
  win.window = win;
  vm.runInContext(SRC, vm.createContext(win), { filename: 'fl-brief-router.js' });
  return { R: win.FLBriefRouter, calls, fetches };
}

const ITEMS = [
  { id: 'deadlines:deadline:d1', feed: 'deadlines', kind: 'deadline', sev: 'amber', title: 'Tax filing: due in 10 days',
    detail: 'Due 2026-06-11.', lead: 'margo', co: null, open: 'taxes', emergency: false, contacts: null },
  { id: 'work_orders:emergency:w1', feed: 'work_orders', kind: 'emergency', sev: 'red', title: 'EMERGENCY: Plumbing at 12 Rivergate Ln',
    detail: 'Water leak.', lead: 'jordan', co: 'tars', open: 'maintenance', emergency: true, system: 'plumbing',
    contacts: { names: ['Flow Right Plumbing', 'Pat Partner'], sms: ['+19035550102', 'javascript:alert(1)'],
      email: ['dispatch@flowright.test', 'x@y.test?bcc=evil@z.test'], subject: 'EMERGENCY: Plumbing at 12 Rivergate Ln',
      body: 'EMERGENCY - Plumbing at 12 Rivergate Ln: Water leak.' } },
  { id: 'rent:late_rent:u1', feed: 'rent', kind: 'late_rent', sev: 'red', title: '12 Rivergate Ln · A: rent 12 days late',
    detail: '$1,350 owed.', lead: 'reed', co: 'dean', open: 'rent-roll', emergency: false, contacts: null },
  { id: 'x:y:z', feed: 'drafts', kind: 'pending_drafts', sev: 'amber', title: 'From the future', detail: '',
    lead: 'nobody', co: null, open: 'no-such-tile', emergency: false, contacts: null },
  { id: 'bad', sev: 'red' },   // no title: dropped
];
const FEEDS = { watchlist: { status: 'refused' }, deadlines: { status: 'ok' }, rent: { status: 'withheld' },
  work_orders: { status: 'ok' }, insurance: { status: 'down' }, drafts: { status: 'not_set_up' } };

(async () => {
  section('1. signed out: empty, no call, no fetch');
  {
    const { R, calls, fetches } = load({ authed: false });
    const r = await R.build();
    eq([r.attn.length, r.brief.length, r.live, r.allClear], [0, 0, false, false], 'nothing is shown and nothing is claimed');
    eq(calls, [], 'no API call without a session');
    eq(fetches, [], 'no file fetched (no sample data on any path)');
    const none = load({ api: false });
    const r2 = await none.R.build();
    eq([r2.attn.length, r2.brief.length], [0, 0], 'no API client: still empty');
    eq(none.fetches, [], 'and still no fetch');
  }

  section('2. signed in: one read of /api/brief, with the approval knob');
  {
    const { R, calls, fetches } = load({ authed: true, answer: () => ({ ok: true, status: 200, data: { items: [], feeds: {}, all_clear: true } }) });
    const r = await R.build();
    eq(calls, ['GET /api/brief?as_of=2026-12-04'], "no knob saved: the server default is used, and today is the browser's own day");
    eq(fetches, [], 'no file fetched');
    eq([r.live, r.allClear], [true, true], 'an all-clear the server stated is carried through');
    const knob = load({ authed: true, suffix: '::acct-1',
      storage: { 'tcc_tile_settings::maintenance::Rivergate::acct-1': JSON.stringify({ values: { approval_threshold: 2500 } }),
        'tcc_tile_settings::maintenance::Other::acct-2': JSON.stringify({ values: { approval_threshold: 9 } }) },
      answer: () => ({ ok: true, status: 200, data: { items: [] } }) });
    await knob.R.build();
    eq(knob.calls, ['GET /api/brief?as_of=2026-12-04&wo_approval=2500'], "this person's knob is sent, not another account's");
    const junk = load({ authed: true, storage: { 'tcc_tile_settings::maintenance::x': JSON.stringify({ values: { approval_threshold: 'lots' } }) },
      answer: () => ({ ok: true, status: 200, data: { items: [] } }) });
    await junk.R.build();
    eq(junk.calls, ['GET /api/brief?as_of=2026-12-04'], 'a knob that is not a number is not sent');
    // F4: the Rent Roll's grace period and red line ride along, so the brief's late rent matches the Rent Roll screen
    const rent = load({ authed: true, suffix: '::acct-1',
      storage: { 'tcc_tile_settings::rent-roll::Rivergate::acct-1': JSON.stringify({ values: { grace_days: 3, late_red_days: '15' } }),
        'tcc_tile_settings::rent-roll::Other::acct-2': JSON.stringify({ values: { grace_days: 20, late_red_days: 40 } }) },
      answer: () => ({ ok: true, status: 200, data: { items: [] } }) });
    await rent.R.build();
    eq(rent.calls, ['GET /api/brief?as_of=2026-12-04&grace_days=3&late_red_days=15'], "this person's Rent Roll grace period and red line are sent, not another account's");
    const both = load({ authed: true,
      storage: { 'tcc_tile_settings::maintenance::x': JSON.stringify({ values: { approval_threshold: 2500 } }),
        'tcc_tile_settings::rent-roll::x': JSON.stringify({ values: { grace_days: 7 } }) },
      answer: () => ({ ok: true, status: 200, data: { items: [] } }) });
    await both.R.build();
    eq(both.calls, ['GET /api/brief?as_of=2026-12-04&wo_approval=2500&grace_days=7'], 'only the knobs saved are sent; a missing one is left to the server default');
    const clamp = load({ authed: true,
      storage: { 'tcc_tile_settings::rent-roll::x': JSON.stringify({ values: { grace_days: 45.4, late_red_days: 0 } }) },
      answer: () => ({ ok: true, status: 200, data: { items: [] } }) });
    await clamp.R.build();
    eq(clamp.calls, ['GET /api/brief?as_of=2026-12-04&grace_days=30&late_red_days=1'], 'out-of-range knobs are held to the range the Rent Roll uses (and the server accepts)');
    const rjunk = load({ authed: true,
      storage: { 'tcc_tile_settings::rent-roll::x': JSON.stringify({ values: { grace_days: 'soon', late_red_days: '' } }) },
      answer: () => ({ ok: true, status: 200, data: { items: [] } }) });
    await rjunk.R.build();
    eq(rjunk.calls, ['GET /api/brief?as_of=2026-12-04'], 'Rent Roll knobs that are not numbers are not sent');
  }

  section('3. items map onto the unchanged {attn, brief} contract');
  {
    const { R } = load({ authed: true, answer: () => ({ ok: true, status: 200, data: { items: ITEMS, feeds: FEEDS, all_clear: false } }) });
    const r = await R.build();
    eq(r.attn.map((i) => i.t), ['EMERGENCY: Plumbing at 12 Rivergate Ln', '12 Rivergate Ln · A: rent 12 days late'],
      'red items in Needs-Attention, the emergency pinned first');
    eq(r.brief.map((i) => i.t), ['Tax filing: due in 10 days', 'From the future'], 'amber items in Today\'s Brief');
    const em = r.attn[0];
    eq([em.sev, em.emergency, em.system, em.open, em.lead.name, em.co.name], ['red', true, 'plumbing', 'maintenance', 'Jordan', 'TARS'],
      'the emergency carries its lead, co-lead and tile');
    eq([r.attn[1].lead.name, r.attn[1].co.name, r.attn[1].open], ['Reed', 'Dean', 'rent-roll'], 'late rent: Reed with Dean on notice');
    eq(Object.keys(r.brief[0]).sort(), ['d', 'lead', 'open', 'sev', 't'], 'a plain item has exactly the contract keys');
    eq([r.brief[1].open, r.brief[1].lead.name], [null, 'TARS'], 'an unknown tile is dropped and an unknown lead falls to TARS');
    ok(!('alert' in r.attn[1]), 'no contacts -> no Text/Email buttons');

    section('4. emergency links: device sms:/mailto: only, malformed values never reach a link');
    eq(em.alert.sms, '+19035550102', 'only a well-formed phone number is kept');
    eq(em.alert.email, 'dispatch@flowright.test', 'an address carrying extra mail headers is dropped');
    eq(em.alert.names, 'Flow Right Plumbing, Pat Partner', 'who it reaches is named');
    eq([em.alert.subject, em.alert.body], ['EMERGENCY: Plumbing at 12 Rivergate Ln', 'EMERGENCY - Plumbing at 12 Rivergate Ln: Water leak.'],
      'subject and body from the server');
    ok(!/fetch\s*\(|XMLHttpRequest|sendBeacon/.test(SRC), 'the router never sends anything itself');

    section('5. per-feed status');
    eq(r.feeds, { watchlist: 'refused', deadlines: 'ok', rent: 'withheld', work_orders: 'ok', insurance: 'down', drafts: 'not_set_up' },
      'every feed\'s status is carried through');
    eq(r.allClear, false, 'not all clear');
  }
  {
    const refused = load({ authed: true, answer: () => ({ ok: false, status: 403, data: { detail: 'no' } }) });
    const r = await refused.R.build();
    eq([r.attn.length, r.brief.length, r.feeds, r.live], [0, 0, { brief: 'refused' }, false], 'a refused brief is empty and says so');
    const down = load({ authed: true, answer: () => ({ ok: false, status: 0, data: null }) });
    const d = await down.R.build();
    eq(d.feeds, { brief: 'down' }, 'an unreachable API is named "down"');
    const throws = load({ authed: true, answer: () => { throw new Error('boom'); } });
    const t = await throws.R.build().catch(() => 'rejected');
    eq(t && t.feeds, { brief: 'down' }, 'a throwing client never rejects the brief');
    eq(throws.R.fromBrief(null).attn.length, 0, 'fromBrief(null) is empty');
  }

  section('6. no brief path fetches the sample deadlines (or the other brief stubs)');
  {
    const files = ['app.js', 'agents.js', 'index.html', 'sw.js'];
    for (const f of fs.readdirSync(path.join(ROOT, 'shared'))) if (f.endsWith('.js')) files.push('shared/' + f);
    for (const d of fs.readdirSync(path.join(ROOT, 'layers'))) {
      const dir = path.join(ROOT, 'layers', d, 'artifact');
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) if (/\.(js|html)$/.test(f)) files.push('layers/' + d + '/artifact/' + f);
    }
    const hits = files.filter((f) => fs.existsSync(path.join(ROOT, f)) && /STUB_DEADLINES/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    eq(hits, [], 'nothing outside data/ and tests/ names STUB_DEADLINES');
    ok(!/STUB_(PROPERTIES|DEADLINES|RENT_ROLL|WORKORDERS|CONNECTIONS)/.test(SRC), 'the router names no sample file at all');
    ok(/\/api\/brief/.test(SRC), 'the router reads /api/brief');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
