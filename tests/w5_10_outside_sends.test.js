'use strict';
/* W5-10 — the "Outside sends" card on the Connections screen, run (not grepped) against the mini DOM with a fake API.
   Run:  node tests/w5_10_outside_sends.test.js   (exit code 1 on failure)

     1. Nothing extra on load: the card waits for the owner's click, so opening the screen still reads only the
        status route (and the owner's team list). A member sees one plain sentence and no button.
     2. After the click: one line per connector from connectors[] (on / off / on but not set up), and the last 20
        sends as plain words ("Text to ***1234: not sent, texting is turned off").
     3. Honest states: nothing sent yet, the database update missing (installed:false), 403, 400/409 (no business),
        404 (route not deployed), no answer.
     4. Escaping: summary and recipient_hint carrying markup are shown as text, never as elements.
     5. "Show older" asks with the next_before cursor URL-encoded (a raw "+" in "+00:00" would arrive as a space).
     6. No hand-rolled fetch: every read goes through flApi.callX. Made-up data only. */
const { loadTile, settle, read, text, inlineScript } = require('./w2_30_tile_harness');

const TILE = 'layers/connections/artifact/index.html';
const MARK = 'GET /api/connections/status';
let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

const OWNER_ME = { ok: true, status: 200, data: { role: 'owner', tenant_id: 't-1', is_genesis: false } };
const MEMBER_ME = { ok: true, status: 200, data: { role: 'user', tenant_id: 't-1', is_genesis: false } };
const STATUS = {
  tenant_id: 't-1', db: { ok: true }, agent: { checked: false, reachable: null },
  google: { available: true, connected: false },
  text_tars: { available: true, entitled: false },
  allow_list: { available: true, entitled: false, visible: true },
  plaid: { available: true, visible: true, env: 'sandbox', items: [], needs_review: 0 },
  documents: { available: true, count: 0 },
  team: { available: true, visible: true, total: 1, active: 1 },
  transactions: { available: true, latest_date: null }, mail_sender: {}, switches: {},
};
const CONNECTORS = [
  { name: 'sms', actions: ['send'], switch: 'sms_outbound_enabled', on: false, configured: true },
  { name: 'email', actions: ['send'], switch: 'mail_send_enabled', on: true, configured: false },
  { name: 'gmail', actions: ['create_draft'], switch: 'gmail_drafts_enabled', on: true, configured: true },
  { name: 'google_calendar', actions: ['create_event'], switch: 'calendar_write_enabled', on: false, configured: true },
];
function item(over) {
  return Object.assign({ id: 's-' + Math.random().toString(16).slice(2), connector: 'sms', action: 'send', origin: 'human',
    status: 'blocked', block_reason: 'switch_off', recipient_hint: '***1234', redirected: false, summary: null,
    attempts: 1, error_code: null, created_at: '2026-12-10T15:00:00+00:00', sent_at: null }, over || {});
}
const ITEMS = [
  item(),
  item({ connector: 'email', status: 'sent', block_reason: null, recipient_hint: 'j***@example.com', redirected: true, summary: 'Lease renewal note' }),
  item({ connector: 'gmail', action: 'create_draft', status: 'failed', block_reason: null, error_code: 'unknown_outcome', recipient_hint: 'p***@example.com' }),
  item({ connector: 'google_calendar', action: 'create_event', status: 'blocked', block_reason: 'rate_limited', recipient_hint: null }),
  item({ connector: 'email', status: 'blocked', block_reason: 'not_configured', recipient_hint: 'k***@example.com' }),
  item({ connector: 'sms', status: 'failed', block_reason: null, error_code: 'provider_down' }),
];
const OKS = (d) => ({ ok: true, status: 200, data: d });

function world(me, sends, extra) {
  return loadTile(TILE, MARK, { me, respond: (m, p, b) => {
    if (m === 'GET' && p === '/api/connections/status') return OKS(STATUS);
    if (m === 'GET' && p === '/api/team') return OKS([]);
    if (m === 'GET' && p.indexOf('/api/connections/sends') === 0) return typeof sends === 'function' ? sends(p) : sends;
    return extra ? extra(m, p, b) : null;
  } });
}
const sendCalls = (t) => t.calls.filter((c) => c.p.indexOf('/api/connections/sends') === 0);
function cardText(t) {
  const cards = Array.from(t.doc.querySelectorAll('.conn'));
  const c = cards.find((el) => /OUTSIDE SENDS/.test(el.textContent));
  return c ? c.textContent.replace(/\s+/g, ' ') : '';
}
function cardEl(t) { return Array.from(t.doc.querySelectorAll('.conn')).find((el) => /OUTSIDE SENDS/.test(el.textContent)); }
async function open(t) {
  await settle();
  const b = t.doc.querySelector('[data-act="sends-load"]');
  if (b) b.click();
  await settle();
}

(async function main() {
  const src = read(TILE);

  section('1. nothing extra on load; members see one sentence');
  let t = world(OWNER_ME, OKS({ installed: true, connectors: CONNECTORS, items: ITEMS, next_before: null }));
  await settle();
  eq(sendCalls(t).length, 0, 'opening the screen does not read the sends');
  ok(/OUTSIDE SENDS/.test(text(t.doc)), 'the card is drawn');
  ok(!!t.doc.querySelector('[data-act="sends-load"]'), 'with a Show outside sends button for the owner');
  t = world(MEMBER_ME, OKS({ installed: true, connectors: CONNECTORS, items: ITEMS, next_before: null }));
  await settle();
  ok(/Only the account owner can see what was sent outside Foundation Layer\./.test(cardText(t)), 'a member is told only the owner sees it');
  ok(!t.doc.querySelector('[data-act="sends-load"]'), 'and gets no button');
  eq(sendCalls(t).length, 0, 'and nothing is read');
  t = loadTile(TILE, MARK, { authed: false });
  await settle();
  eq(t.calls.length, 0, 'signed out: nothing is asked');

  section('2. connectors and the last sends, in plain words');
  t = world(OWNER_ME, OKS({ installed: true, connectors: CONNECTORS, items: ITEMS, next_before: null }));
  await open(t);
  eq(sendCalls(t).map((c) => c.p), ['/api/connections/sends?limit=20'], 'one read of the last 20');
  let tx = cardText(t);
  ok(/Texting: off/.test(tx), 'texting off');
  ok(/Email sending: on, but not set up yet/.test(tx), 'email on but not set up');
  ok(/Gmail drafts: on/.test(tx) && /Google Calendar writing: off/.test(tx), 'gmail on, calendar off');
  ok(/Text to \*\*\*1234: not sent, texting is turned off/.test(tx), 'a switched-off text reads plainly');
  ok(/Email to j\*\*\*@example\.com: sent to the test address instead/.test(tx), 'a redirected send says so');
  ok(/Lease renewal note/.test(tx), 'the summary is shown');
  ok(/Gmail draft for p\*\*\*@example\.com: timed out; it may have gone through, so it will not be sent again/.test(tx), 'an unknown outcome is honest');
  ok(/Calendar event: not sent, too many sends in a short time/.test(tx), 'a rate-limited calendar event');
  ok(/Email to k\*\*\*@example\.com: not sent, it is not set up yet/.test(tx), 'a send that is not set up');
  ok(/Text to \*\*\*1234: did not go through/.test(tx), 'a failed text');
  ok(/Dec 10, 2026/.test(tx), 'with the date');
  ok(!t.doc.querySelector('[data-act="sends-more"]'), 'no Show older without a cursor');
  ok(!/sms_outbound_enabled|provider_down|attempts/.test(tx), 'no setting names or codes on screen');

  section('3. honest states');
  t = world(OWNER_ME, OKS({ installed: true, connectors: CONNECTORS, items: [], next_before: null }));
  await open(t);
  ok(/Nothing has been sent outside Foundation Layer\./.test(cardText(t)), 'an empty ledger says nothing was sent');
  t = world(OWNER_ME, OKS({ installed: false, connectors: CONNECTORS, items: [], detail: 'This part needs a database update that has not been applied yet.' }));
  await open(t);
  ok(/This part needs a database update that has not been applied yet\./.test(cardText(t)), 'installed:false gives the house sentence');
  ok(!/Nothing has been sent/.test(cardText(t)), 'and does not claim nothing was sent');
  ok(/Texting: off/.test(cardText(t)), 'the switch lines still show');
  t = world(OWNER_ME, { ok: false, status: 403, data: { detail: 'no' } });
  await open(t);
  ok(/Only the account owner can see what was sent outside Foundation Layer\./.test(cardText(t)), '403 reads owner-only');
  t = world(OWNER_ME, { ok: false, status: 409, data: { detail: 'no tenant' } });
  await open(t);
  ok(/not linked to a business account/.test(cardText(t)), '409 reads as no business');
  t = world(OWNER_ME, { ok: false, status: 404, data: { detail: 'Not Found' } });
  await open(t);
  ok(/needs a server update/.test(cardText(t)), '404 reads as a server update not made yet');
  t = world(OWNER_ME, { ok: false, status: 0, data: null });
  await open(t);
  ok(/No answer from the server/.test(cardText(t)), 'no answer reads as no answer');
  ok(!!t.doc.querySelector('[data-act="sends-load"]'), 'with a Check again button');
  ok(/Checked with the server just now/.test(text(t.doc)), 'and the rest of the screen is unaffected');

  section('4. escaping');
  t = world(OWNER_ME, OKS({ installed: true, connectors: [{ name: '<i>x</i>', on: true, configured: true }],
    items: [item({ recipient_hint: '"><img src=x onerror=alert(1)>', summary: '<script>alert(2)</script><b>bold</b>' })], next_before: null }));
  await open(t);
  const card = cardEl(t);
  ok(!!card && !card.querySelector('img') && !card.querySelector('script') && !card.querySelector('i'), 'no element is made from a value');
  ok(!Array.from(card.querySelectorAll('b')).some((b) => /bold/.test(b.textContent)), 'markup in a summary stays text');
  ok(/<img src=x onerror=alert\(1\)>/.test(card.textContent) && /<script>alert\(2\)<\/script>/.test(card.textContent), 'the hint and summary are shown as text');

  section('5. Show older encodes the cursor');
  const cursor = '2026-12-10T15:00:00.123456+00:00';
  t = world(OWNER_ME, (p) => (p.indexOf('before=') < 0
    ? OKS({ installed: true, connectors: CONNECTORS, items: [item({ summary: 'newest' })], next_before: cursor })
    : OKS({ installed: true, connectors: CONNECTORS, items: [item({ summary: 'older one' })], next_before: null })));
  await open(t);
  const more = t.doc.querySelector('[data-act="sends-more"]');
  ok(!!more, 'a Show older button with a cursor');
  more.click();
  await settle();
  const last = sendCalls(t).pop();
  eq(last && last.p, '/api/connections/sends?limit=20&before=' + encodeURIComponent(cursor), 'the cursor is URL-encoded');
  ok(last && last.p.indexOf('+') < 0 && last.p.indexOf('%2B00%3A00') > 0, 'the "+" travels as %2B');
  tx = cardText(t);
  ok(/newest/.test(tx) && /older one/.test(tx), 'older sends are added below the newer ones');
  ok(!t.doc.querySelector('[data-act="sends-more"]'), 'no Show older at the end');

  section('6. no hand-rolled fetch');
  const script = inlineScript(src, MARK);
  ok(!/\bfetch\s*\(/.test(script), 'the tile script calls no fetch() of its own');
  ok(/api\('GET', sendsPath\(before\)\)/.test(script), 'the sends read goes through the flApi.callX wrapper');
  ok(sendCalls(t).length === 2, 'and the fake flApi saw both reads');

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL: ' + (e && e.stack || e)); process.exit(1); });
