#!/usr/bin/env node
/* tests/w5_08_magic_link.test.js — W5-08 magic-link sign-in in shared/fl-auth.js (built OFF).

   Plain node, no framework, no network:   node tests/w5_08_magic_link.test.js     (exit 1 on any failure)

   The real fl-auth.js runs in a fake window (vm), as tests/w3_11_auth.test.js does: a fake localStorage, a fake
   history, and a fake fetch that records every request to the (made-up) sign-in service. Every token is made up.

   What it proves:
     1  the flag is set nowhere in the repo; off: requestMagicLink sends nothing, mountMagicLink adds nothing,
        a magic-link answer in the address is stripped and NOT stored
     2  on: ONE POST to /auth/v1/otp with {email, create_user:false} and redirect_to = the board's own origin;
        200 -> ok, 400/422 (no such account) -> the same ok, 429 -> rate_limited, 5xx -> failed,
        a network failure -> network, an empty address sends nothing
     3  consume: the tokens are stored (token, refresh, exp, email), the ended note cleared, the hash stripped
     4  consume with a verified authenticator factor: nothing stored before the verify; the stored token is the
        verify answer's; a cancelled code stores nothing
     5  type=recovery is ignored (left in the address for /reset-password/), and so is a hash without a token
     6  mountMagicLink on: one button right after "Forgot password?", wired to #gate-email / #gate-err, neutral words,
        mounted once */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.resolve(__dirname, '..');
const AUTH_SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-auth.js'), 'utf8');
const AUTH_URL = 'https://auth.example.test';
const BOARD = 'https://board.example.test';

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fakeJwt(claims) { return 'eyJhbGciOiJFUzI1NiJ9.' + b64url(claims) + '.made-up-signature'; }
const AAL1 = fakeJwt({ sub: 'u-1', aal: 'aal1', amr: [{ method: 'otp' }] });
const AAL2 = fakeJwt({ sub: 'u-1', aal: 'aal2' });
const F1 = { id: 'F1', factor_type: 'totp', status: 'verified', friendly_name: 'Phone' };

function response(status, body) {
  return { ok: status >= 200 && status < 300, status,
           json: () => (body === undefined ? Promise.reject(new Error('no body')) : Promise.resolve(body)) };
}

/* one fresh window per scenario. handler(req) -> [status, body] | 'reject' */
function makeWindow(handler, opts) {
  opts = opts || {};
  const store = new Map(opts.seed || []);
  const localStorage = {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
  };
  const reqs = [];
  const replaced = [];
  const events = [];
  function fetch(url, o) {
    o = o || {};
    if (new URL(url).origin !== new URL(AUTH_URL).origin) return Promise.reject(new Error('unexpected host ' + url));
    const headers = o.headers || {};
    const req = { url, path: url.slice(AUTH_URL.length), method: o.method || 'GET', headers,
                  bearer: String(headers.Authorization || '').replace(/^Bearer /, ''),
                  body: o.body === undefined ? undefined : JSON.parse(o.body),
                  snapshot: Array.from(store.keys()).sort() };
    reqs.push(req);
    const a = handler(req, store);
    if (a === 'reject') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve(response(a[0], a[1]));
  }
  const location = { origin: BOARD, href: BOARD + '/' + (opts.hash || ''), pathname: opts.pathname || '/', search: '',
                     hash: opts.hash || '', reload() {} };
  const history = { replaceState(_s, _t, url) { replaced.push(url); location.hash = ''; } };
  const quiet = { log() {}, warn() {}, error() {}, info() {} };
  const w = { localStorage, fetch, console: quiet, setTimeout, clearTimeout, AbortController, URLSearchParams,
              atob: (s) => Buffer.from(s, 'base64').toString('binary'),
              FL_SUPABASE: { url: AUTH_URL, anon: 'anon-test-key' },
              addEventListener() {}, dispatchEvent(e) { events.push(e && e.type); },
              CustomEvent: function (type) { this.type = type; }, location, history };
  if (opts.flag !== undefined) w.FL_MAGIC_LINK_ENABLED = opts.flag;
  if (opts.document) w.document = opts.document;
  w.window = w; w.top = w; w.self = w;
  vm.createContext(w);
  vm.runInContext(AUTH_SRC, w, { filename: 'shared/fl-auth.js' });
  return { w, store, reqs, replaced, events, location };
}

const LINK_HASH = '#access_token=' + AAL1 + '&expires_at=1999999999&expires_in=3600&refresh_token=R-link' +
                  '&token_type=bearer&type=magiclink';
const USER = { id: 'u-1', email: 'pat@rivergate.test', factors: [] };

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed += 1; console.log('  ok    ' + name); }
  else { failed += 1; console.log('  FAIL  ' + name + (detail ? '  (' + detail + ')' : '')); }
}
async function scenario(title, fn) {
  console.log(title);
  try { await fn(); }
  catch (e) { failed += 1; console.log('  FAIL  threw: ' + (e && e.stack || e)); }
}

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    if (name === '.git' || name === 'node_modules' || name === 'tests') continue;
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(js|html)$/.test(name)) out.push(p);
  }
  return out;
}

function gateDoc() {
  return createDocument(
    '<body><div class="gate" id="login-gate"><div class="gate-card">' +
      '<input id="gate-email" type="email">' +
      '<button class="gate-btn primary" type="button" id="gate-signin">Sign in</button>' +
      '<button class="gate-link" type="button" id="gate-forgot">Forgot password?</button>' +
      '<div class="gate-note" id="gate-err" style="display:none"></div>' +
    '</div></div></body>');
}

(async () => {
  await scenario('(1) the flag is set nowhere, and off means nothing happens', async () => {
    const setters = walk(ROOT, []).filter((p) => /FL_MAGIC_LINK_ENABLED\s*=[^=]/.test(fs.readFileSync(p, 'utf8')));
    check('no file sets window.FL_MAGIC_LINK_ENABLED', setters.length === 0, setters.join(', '));

    const { w, reqs } = makeWindow(() => [200, {}]);
    check('magicLinkEnabled() is false by default', w.flAuth.magicLinkEnabled() === false);
    const res = await w.flAuth.requestMagicLink('pat@rivergate.test');
    check('requestMagicLink answers not_enabled', res.error === 'not_enabled');
    check('no request was sent', reqs.length === 0, String(reqs.length));

    const truthy = makeWindow(() => [200, {}], { flag: 'true' });
    check('a truthy string is not "on"', truthy.w.flAuth.magicLinkEnabled() === false);
    await truthy.w.flAuth.requestMagicLink('pat@rivergate.test');
    check('…and sends nothing', truthy.reqs.length === 0);

    const doc = gateDoc();
    const off = makeWindow(() => [200, {}], { document: doc });
    const gate = doc.getElementById('login-gate');
    check('mountMagicLink adds nothing while off', off.w.flAuth.mountMagicLink(gate) === false &&
      !doc.getElementById('gate-magic'));

    const fromLink = makeWindow(() => [200, USER], { hash: LINK_HASH });
    const out = await fromLink.w.flAuth.linkSession;
    check('a magic-link answer is not taken while off', out.consumed === false && out.error === 'not_enabled');
    check('…the tokens are not stored', !fromLink.store.has('fl_auth_token') && !fromLink.store.has('fl_auth_refresh'));
    check('…no request was sent', fromLink.reqs.length === 0);
    check('…and they leave the address bar', fromLink.replaced.length === 1 && fromLink.location.hash === '');
  });

  await scenario('(2) on: one POST to /auth/v1/otp that never creates an account', async () => {
    const { w, reqs } = makeWindow((r) => (r.path.startsWith('/auth/v1/otp') ? [200, {}] : [500, {}]), { flag: true });
    const res = await w.flAuth.requestMagicLink('  pat@rivergate.test ');
    check('200 -> ok', res.ok === true, JSON.stringify(res));
    check('exactly one request', reqs.length === 1);
    const r = reqs[0];
    check('POST /auth/v1/otp', r.method === 'POST' && r.path.split('?')[0] === '/auth/v1/otp');
    const rt = new URL(r.url).searchParams.get('redirect_to');
    check('redirect_to is the board itself (allow-listed origin)', rt === BOARD + '/', rt);
    check('body is exactly {email, create_user:false}',
      JSON.stringify(r.body) === JSON.stringify({ email: 'pat@rivergate.test', create_user: false }));
    check('the public key header is sent', r.headers.apikey === 'anon-test-key' && !r.headers.Authorization);

    const limited = makeWindow(() => [429, { msg: 'slow down' }], { flag: true });
    check('429 -> rate_limited', (await limited.w.flAuth.requestMagicLink('pat@rivergate.test')).error === 'rate_limited');
    // create_user:false: GoTrue says 422 (or 400) for an address with no account. It must read like a 200,
    // or the two screen messages would tell a stranger which addresses have accounts.
    const unknown = makeWindow(() => [422, { msg: 'Signups not allowed for otp' }], { flag: true });
    const u = await unknown.w.flAuth.requestMagicLink('nobody@rivergate.test');
    check('422 (no such account) -> the same ok as a 200 (no enumeration)', u.ok === true && !u.error, JSON.stringify(u));
    const bad = makeWindow(() => [400, { msg: 'Signups not allowed for otp' }], { flag: true });
    check('400 (no such account) -> the same ok as a 200', (await bad.w.flAuth.requestMagicLink('nobody@rivergate.test')).ok === true);
    const other = makeWindow(() => [500, { msg: 'boom' }], { flag: true });
    check('a 5xx -> the failed answer', (await other.w.flAuth.requestMagicLink('pat@rivergate.test')).error === 'failed');
    const down = makeWindow(() => 'reject', { flag: true });
    check('network failure -> network', (await down.w.flAuth.requestMagicLink('pat@rivergate.test')).error === 'network');
    const empty = makeWindow(() => [200, {}], { flag: true });
    check('an empty address sends nothing', (await empty.w.flAuth.requestMagicLink('  ')).error === 'email_needed' &&
      empty.reqs.length === 0);
  });

  await scenario('(3) consume: the link becomes the session, the hash is cleared', async () => {
    const seed = [['fl_auth_ended', JSON.stringify({ at: 1, email: 'pat@rivergate.test' })]];
    const t = makeWindow((r) => (r.path === '/auth/v1/user' ? [200, USER] : [500, {}]),
      { flag: true, hash: LINK_HASH, seed });
    const out = await t.w.flAuth.linkSession;
    check('consumed', out.consumed === true, JSON.stringify(out));
    check('the user was read with the link token', t.reqs.length === 1 && t.reqs[0].bearer === AAL1);
    check('the token is stored', t.store.get('fl_auth_token') === AAL1);
    check('the refresh token is stored', t.store.get('fl_auth_refresh') === 'R-link');
    check('the expiry is stored', Number(t.store.get('fl_auth_exp')) > Date.now());
    check('the email is stored', t.store.get('fl_auth_email') === 'pat@rivergate.test');
    check('the ended note is cleared', !t.store.has('fl_auth_ended'));
    check('the hash is stripped with replaceState', t.replaced.length === 1 && t.replaced[0] === '/' &&
      t.location.hash === '');
    check('the board is told', t.events.includes('fl:auth-linked'));

    const dead = makeWindow(() => [401, { msg: 'expired' }], { flag: true, hash: LINK_HASH });
    const d = await dead.w.flAuth.linkSession;
    check('an expired link stores nothing', d.consumed === false && d.error === 'link_expired' &&
      !dead.store.has('fl_auth_token'));
  });

  await scenario('(4) consume with a verified authenticator factor: nothing stored before the verify', async () => {
    const t = makeWindow((r) => {
      if (r.path === '/auth/v1/user') return [200, Object.assign({}, USER, { factors: [F1] })];
      if (r.path === '/auth/v1/factors/F1/challenge') return [200, { id: 'CH1' }];
      if (r.path === '/auth/v1/factors/F1/verify') {
        return [200, { access_token: AAL2, refresh_token: 'R-aal2', expires_in: 3600, user: USER }];
      }
      return [500, {}];
    }, { flag: true, hash: '' });
    t.location.hash = LINK_HASH;
    let asked = 0;
    const out = await t.w.flAuth.consumeLinkSession({ askCode: () => { asked++; return '123456'; } });
    check('consumed after the code', out.consumed === true, JSON.stringify(out));
    check('the code was asked once', asked === 1);
    const ch = t.reqs.find((r) => r.path.endsWith('/challenge'));
    check('the challenge carries the link (aal1) token', ch && ch.bearer === AAL1);
    const v = t.reqs.find((r) => r.path.endsWith('/verify'));
    check('nothing was stored before the verify', v && !v.snapshot.includes('fl_auth_token'), v && v.snapshot.join(','));
    check('the stored token is the verify answer (aal2)', t.store.get('fl_auth_token') === AAL2);
    check('…and its refresh token', t.store.get('fl_auth_refresh') === 'R-aal2');

    const c = makeWindow((r) => {
      if (r.path === '/auth/v1/user') return [200, Object.assign({}, USER, { factors: [F1] })];
      if (r.path === '/auth/v1/factors/F1/challenge') return [200, { id: 'CH1' }];
      if (r.path.startsWith('/auth/v1/logout')) return [204, undefined];
      return [500, {}];
    }, { flag: true });
    c.location.hash = LINK_HASH;
    const co = await c.w.flAuth.consumeLinkSession({ askCode: () => null });
    check('a cancelled code stores nothing', co.consumed === false && !c.store.has('fl_auth_token'), JSON.stringify(co));
  });

  await scenario('(5) recovery links and stray hashes are left alone', async () => {
    const rec = makeWindow(() => [200, USER], { flag: true,
      hash: '#access_token=' + AAL1 + '&refresh_token=R&type=recovery' });
    const out = await rec.w.flAuth.linkSession;
    check('type=recovery is not consumed', out.consumed === false && !out.error);
    check('…nothing requested, nothing stored', rec.reqs.length === 0 && !rec.store.has('fl_auth_token'));
    check('…and the hash stays for /reset-password/', rec.replaced.length === 0 && rec.location.hash.includes('type=recovery'));
    const stray = makeWindow(() => [200, USER], { flag: true, hash: '#type=magiclink' });
    const s = await stray.w.flAuth.linkSession;
    check('a magiclink hash without a token is ignored', s.consumed === false && stray.reqs.length === 0);
    const plain = makeWindow(() => [200, USER], { flag: true, hash: '#/home' });
    check('an ordinary hash is ignored', (await plain.w.flAuth.linkSession).consumed === false && plain.replaced.length === 0);
  });

  await scenario('(5b) RB-05: an expired or used link (GoTrue error fragment) is said, and leaves the address', async () => {
    const ERR = '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired';
    const on = makeWindow(() => [200, USER], { flag: true, hash: ERR });
    const r = await on.w.flAuth.linkSession;
    check('flag on: answers link_expired', r.consumed === false && r.error === 'link_expired', JSON.stringify(r));
    check('…the error leaves the address bar', on.replaced.length === 1 && on.location.hash === '');
    check('…nothing requested, nothing stored', on.reqs.length === 0 && !on.store.has('fl_auth_token'));
    const off = makeWindow(() => [200, USER], { hash: ERR });
    const ro = await off.w.flAuth.linkSession;
    check('flag off: the error fragment is left alone', ro.consumed === false && !ro.error && off.replaced.length === 0);
    const half = makeWindow(() => [200, USER], { flag: true, hash: '#error=something' });
    const rh = await half.w.flAuth.linkSession;
    check('an error hash without error_code is not ours', rh.consumed === false && !rh.error && half.replaced.length === 0);
    const tile = makeWindow(() => [200, USER], { flag: true, hash: ERR, pathname: '/layers/accounts-banking/artifact/index.html' });
    const rt = await tile.w.flAuth.linkSession;
    check('a tile page leaves the error fragment alone (only the board root takes it)',
      rt.consumed === false && !rt.error && tile.replaced.length === 0 && tile.location.hash === ERR);
  });

  await scenario('(6) mountMagicLink when on: one button after "Forgot password?"', async () => {
    const doc = gateDoc();
    const t = makeWindow((r) => (r.path.startsWith('/auth/v1/otp') ? [200, {}] : [500, {}]), { flag: true, document: doc });
    t.w.document = doc;
    const gate = doc.getElementById('login-gate');
    check('mounted', t.w.flAuth.mountMagicLink(gate) === true);
    check('not mounted twice', t.w.flAuth.mountMagicLink(gate) === false && doc.querySelectorAll('#gate-magic').length === 1);
    const btn = doc.getElementById('gate-magic');
    check('it sits right after Forgot password?', doc.getElementById('gate-forgot').nextSibling === btn);
    check('its words', btn.textContent === 'Email me a sign-in link');
    const err = doc.getElementById('gate-err');
    btn.click();
    await new Promise((r) => setImmediate(r));
    check('an empty address asks for it and sends nothing', /Enter your email above first/.test(err.textContent) && t.reqs.length === 0);
    doc.getElementById('gate-email').value = 'pat@rivergate.test';
    btn.click();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    check('one request went out', t.reqs.length === 1 && t.reqs[0].body.create_user === false);
    check('the words are neutral (no enumeration)', /If an account exists for pat@rivergate\.test, a sign-in link is on its way/.test(err.textContent), err.textContent);
    check('…set as text, never markup', !/<[a-z]/i.test(err.innerHTML || ''));
  });

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
