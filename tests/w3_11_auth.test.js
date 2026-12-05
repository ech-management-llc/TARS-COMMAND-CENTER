#!/usr/bin/env node
/* tests/w3_11_auth.test.js — W3-11 auth hardening in shared/fl-auth.js.

   Plain node, no framework, no network:   node tests/w3_11_auth.test.js     (exit 1 on any failure)

   The real fl-auth.js is loaded into a fake window (vm) with a fake localStorage and a fake fetch that records every
   request to the (made-up) sign-in service and answers it from a per-scenario script. Every token below is made up.

   What it proves:
     1  no factor: one password POST, the token is stored, no challenge
     2  a verified TOTP factor: nothing stored before verify; challenge to /factors/F1/challenge with the aal1 Bearer;
        verify body exactly {challenge_id, code}; the stored token and refresh token are the verify answer's
     3  wrong code then right code: the second verify succeeds, two challenges were sent, the prompt saw the words
     4  cancel: the error text, storage empty, logout?scope=local sent with the aal1 token
     5  an unverified factor only: treated as no factor
     6  changePassword: 7 characters sends nothing; 8 sends PUT {password}; 401 -> session_expired; reauth mapping
     7  signOutAll: global logout with Bearer; storage cleared even when fetch rejects (revoked:false)
     8  enroll never persists the secret; not-enabled -> not_enabled; verifyEnroll stores aal2; unenroll DELETEs
     9  aal(): aal2 / aal1 / null for garbage
    10  the default code prompt (tests/mini_dom.js): one-time-code input, Cancel resolves null, mounts once
    11  not configured / network: the documented answers, nothing throws
    12  signOutAll with a stale token: the shared refresh runs first and the global logout carries the NEW Bearer;
        a 401 on a token that looked fresh is refreshed and retried once; a dead refresh says session_expired
    13  verify answers that are not a wrong code: 429 says wait (not "wrong code"), 401 ends the half session */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.resolve(__dirname, '..');
const AUTH_SRC = fs.readFileSync(path.join(ROOT, 'shared', 'fl-auth.js'), 'utf8');
const AUTH_URL = 'https://auth.example.test';

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fakeJwt(claims) { return 'eyJhbGciOiJFUzI1NiJ9.' + b64url(claims) + '.made-up-signature'; }
const AAL1 = fakeJwt({ sub: 'u-1', aal: 'aal1' });
const AAL2 = fakeJwt({ sub: 'u-1', aal: 'aal2', amr: [{ method: 'totp' }, { method: 'password' }] });

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: () => (body === undefined ? Promise.reject(new Error('no body')) : Promise.resolve(body)) };
}

/* one fresh window per scenario. handler(req) -> [status, body] | 'reject' */
function makeWindow(handler, opts) {
  opts = opts || {};
  const store = new Map();
  const localStorage = {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    key(i) { return Array.from(store.keys())[i] ?? null; },
    get length() { return store.size; },
  };
  const reqs = [];
  const logs = [];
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
  const quiet = { log: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')),
                  error: (...a) => logs.push(a.join(' ')), info: (...a) => logs.push(a.join(' ')) };
  const w = { localStorage, fetch, console: quiet, setTimeout, clearTimeout, AbortController,
              atob: (s) => Buffer.from(s, 'base64').toString('binary'),
              FL_SUPABASE: opts.unconfigured ? { url: '', anon: '' } : { url: AUTH_URL, anon: 'anon-test-key' },
              addEventListener() {}, dispatchEvent() {}, CustomEvent: function () {},
              location: { origin: 'https://board.example.test', href: 'https://board.example.test/', reload() {} } };
  if (opts.document) w.document = opts.document;
  w.window = w;
  w.top = w; w.self = w;
  vm.createContext(w);
  vm.runInContext(AUTH_SRC, w, { filename: 'shared/fl-auth.js' });
  return { w, store, reqs, logs };
}

const PW_PATH = '/auth/v1/token?grant_type=password';
function grant(factors) {
  return { access_token: AAL1, refresh_token: 'R-aal1', expires_in: 3600,
           user: { id: 'u-1', email: 'pat@rivergate.test', factors: factors || [] } };
}
const VERIFY_ANSWER = { access_token: AAL2, refresh_token: 'R-aal2', expires_in: 3600,
                        user: { id: 'u-1', email: 'pat@rivergate.test' } };
const F1 = { id: 'F1', factor_type: 'totp', status: 'verified', friendly_name: 'Phone' };
function seed(store, tok) {
  store.set('fl_auth_token', tok || AAL1);
  store.set('fl_auth_refresh', 'R-seed');
  store.set('fl_auth_exp', String(Date.now() + 3600 * 1000));
  store.set('fl_auth_email', 'pat@rivergate.test');
}
const tick = () => new Promise((r) => setImmediate(r));
const plain = (x) => JSON.parse(JSON.stringify(x));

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

(async () => {
  await scenario('(1) no factor: password only', async () => {
    const { w, store, reqs } = makeWindow((r) => (r.path === PW_PATH ? [200, grant([])] : [500, {}]));
    let asked = 0;
    const res = await w.flAuth.signIn('pat@rivergate.test', 'made-up-pass', { askCode: () => { asked++; return '123456'; } });
    check('exactly one request, the password POST', reqs.length === 1 && reqs[0].path === PW_PATH && reqs[0].method === 'POST',
      JSON.stringify(reqs.map((r) => r.path)));
    check('the token is stored', store.get('fl_auth_token') === AAL1 && store.get('fl_auth_refresh') === 'R-aal1');
    check('no code was asked for', asked === 0);
    check('return contract {user, access_token}', res.access_token === AAL1 && res.user.email === 'pat@rivergate.test' && !res.error);
  });

  await scenario('(2) a verified TOTP factor: challenge, then verify', async () => {
    const { w, store, reqs } = makeWindow((r) => {
      if (r.path === PW_PATH) return [200, grant([F1])];
      if (r.path === '/auth/v1/factors/F1/challenge') return [200, { id: 'C1', expires_at: 9999999999 }];
      if (r.path === '/auth/v1/factors/F1/verify') return [200, VERIFY_ANSWER];
      return [500, {}];
    });
    let seenStorageAtAsk = null, askState = null;
    const res = await w.flAuth.signIn('pat@rivergate.test', 'made-up-pass', {
      askCode: (st) => { askState = st; seenStorageAtAsk = Array.from(store.keys()); return Promise.resolve(' 123 456 '); },
    });
    const ch = reqs.find((r) => r.path.endsWith('/challenge'));
    const ver = reqs.find((r) => r.path.endsWith('/verify'));
    check('nothing in storage when the code is asked for', seenStorageAtAsk && seenStorageAtAsk.length === 0, JSON.stringify(seenStorageAtAsk));
    check('nothing in storage when verify is sent', ver && ver.snapshot.length === 0, ver && JSON.stringify(ver.snapshot));
    check('challenge goes to /auth/v1/factors/F1/challenge as POST', ch && ch.method === 'POST' && ch.url === AUTH_URL + '/auth/v1/factors/F1/challenge');
    check('challenge carries Bearer aal1 and the apikey', ch && ch.bearer === AAL1 && ch.headers.apikey === 'anon-test-key');
    check('verify carries Bearer aal1', ver && ver.bearer === AAL1);
    check('verify body is exactly {challenge_id, code}', ver && JSON.stringify(ver.body) === JSON.stringify({ challenge_id: 'C1', code: '123456' }),
      ver && JSON.stringify(ver.body));
    check('stored token and refresh are the verify answer', store.get('fl_auth_token') === AAL2 && store.get('fl_auth_refresh') === 'R-aal2');
    check('stored email from the verify answer', store.get('fl_auth_email') === 'pat@rivergate.test');
    check('return contract carries the aal2 token', res.access_token === AAL2 && !res.error);
    check('the prompt was told which factor', askState && askState.factor_id === 'F1' && askState.error === '');
    check('aal() reads aal2 after verify', w.flAuth.aal() === 'aal2');
  });

  await scenario('(3) wrong code, then the right code', async () => {
    let n = 0;
    const { w, store, reqs } = makeWindow((r) => {
      if (r.path === PW_PATH) return [200, grant([F1])];
      if (r.path.endsWith('/challenge')) { n++; return [200, { id: 'C' + n }]; }
      if (r.path.endsWith('/verify')) return r.body.code === '222222' ? [200, VERIFY_ANSWER] : [422, { error_code: 'mfa_verification_failed', msg: 'Invalid TOTP code entered' }];
      return [500, {}];
    });
    const states = [];
    const codes = ['111111', '222222'];
    const res = await w.flAuth.signIn('pat@rivergate.test', 'x', { askCode: (st) => { states.push(plain(st)); return codes.shift(); } });
    const challenges = reqs.filter((r) => r.path.endsWith('/challenge'));
    const verifies = reqs.filter((r) => r.path.endsWith('/verify'));
    check('two challenges were sent', challenges.length === 2, String(challenges.length));
    check('the second verify used the fresh challenge', verifies.length === 2 && verifies[1].body.challenge_id === 'C2');
    check('the second verify succeeded', res.access_token === AAL2 && store.get('fl_auth_token') === AAL2);
    check('the retry prompt carried the plain words',
      states[1] && states[1].error === 'That code did not work. Check the time on your phone and try again.', states[1] && states[1].error);
  });

  await scenario('(4) cancel', async () => {
    const { w, store, reqs } = makeWindow((r) => {
      if (r.path === PW_PATH) return [200, grant([F1])];
      if (r.path.endsWith('/challenge')) return [200, { id: 'C1' }];
      if (r.path.startsWith('/auth/v1/logout')) return [204, undefined];
      return [500, {}];
    });
    const res = await w.flAuth.signIn('pat@rivergate.test', 'x', { askCode: () => Promise.resolve(null) });
    await tick();
    check('the error text', res.error === 'Two-step code needed to finish signing in.', res.error);
    check('storage is empty', store.size === 0, JSON.stringify(Array.from(store.keys())));
    const lo = reqs.find((r) => r.path.startsWith('/auth/v1/logout'));
    check('logout?scope=local sent', lo && lo.path === '/auth/v1/logout?scope=local' && lo.method === 'POST');
    check('with the aal1 token', lo && lo.bearer === AAL1);
    check('no verify was sent', !reqs.some((r) => r.path.endsWith('/verify')));
  });

  await scenario('(5) an unverified factor only', async () => {
    const { w, store, reqs } = makeWindow((r) => (r.path === PW_PATH
      ? [200, grant([{ id: 'F9', factor_type: 'totp', status: 'unverified' }, { id: 'P1', factor_type: 'phone', status: 'verified' }])]
      : [500, {}]));
    const res = await w.flAuth.signIn('pat@rivergate.test', 'x', { askCode: () => '123456' });
    check('one request only', reqs.length === 1);
    check('stored like no factor', store.get('fl_auth_token') === AAL1 && res.access_token === AAL1);
  });

  await scenario('(6) changePassword', async () => {
    let answer = [200, { id: 'u-1' }];
    const { w, store, reqs } = makeWindow(() => answer);
    seed(store);
    const r7 = await w.flAuth.changePassword('1234567');
    check('7 characters: refused, no request', r7.error === 'too_short' && reqs.length === 0, JSON.stringify(r7));
    const r8 = await w.flAuth.changePassword('12345678');
    check('8 characters: one PUT to /auth/v1/user', reqs.length === 1 && reqs[0].method === 'PUT' && reqs[0].path === '/auth/v1/user');
    check('body is exactly {password}', JSON.stringify(reqs[0].body) === JSON.stringify({ password: '12345678' }));
    check('with the Bearer token', reqs[0].bearer === AAL1);
    check('answers {ok:true}', r8.ok === true);
    answer = [401, { msg: 'invalid JWT' }];
    check('401 -> session_expired', (await w.flAuth.changePassword('12345678')).error === 'session_expired');
    answer = [400, { error_code: 'reauthentication_needed', msg: 'Password update requires reauthentication' }];
    check('reauthentication_needed -> reauth_needed', (await w.flAuth.changePassword('12345678')).error === 'reauth_needed');
    answer = [403, { error_code: 'insufficient_aal', msg: 'AAL2 session is required' }];
    check('insufficient_aal -> reauth_needed', (await w.flAuth.changePassword('12345678')).error === 'reauth_needed');
    answer = [422, { msg: '<img src=x onerror=alert(1)> & "stuff"' }];
    const rx = await w.flAuth.changePassword('12345678');
    check('other answers -> the server text, escaped', rx.error === '&lt;img src=x onerror=alert(1)&gt; &amp; &quot;stuff&quot;', rx.error);
    answer = 'reject';
    check('network failure -> network', (await w.flAuth.changePassword('12345678')).error === 'network');
  });

  await scenario('(7) signOutAll', async () => {
    const a = makeWindow((r) => (r.path === '/auth/v1/logout?scope=global' ? [204, undefined] : [500, {}]));
    seed(a.store);
    const r1 = await a.w.flAuth.signOutAll();
    check('global logout POST with Bearer', a.reqs.length === 1 && a.reqs[0].path === '/auth/v1/logout?scope=global'
      && a.reqs[0].method === 'POST' && a.reqs[0].bearer === AAL1);
    check('revoked:true and storage cleared', r1.ok === true && r1.revoked === true && a.store.size === 0, JSON.stringify(r1));
    const b = makeWindow(() => 'reject');
    seed(b.store);
    const r2 = await b.w.flAuth.signOutAll();
    check('fetch rejects: storage still cleared, revoked:false', r2.ok === true && r2.revoked === false && b.store.size === 0, JSON.stringify(r2));
    const c = makeWindow(() => [401, { msg: 'bad jwt' }]);
    seed(c.store);
    const r3 = await c.w.flAuth.signOutAll();
    check('server refuses: storage cleared, revoked:false', r3.revoked === false && c.store.size === 0);
  });

  await scenario('(8) enroll / verifyEnroll / unenroll / listFactors', async () => {
    let mode = 'ok';
    const SECRET = 'MADEUPSECRETBASE32AAAA';
    const { w, store, reqs, logs } = makeWindow((r) => {
      if (r.path === '/auth/v1/factors' && r.method === 'POST') {
        if (mode === 'disabled') return [422, { code: 422, error_code: 'mfa_totp_enroll_not_enabled', msg: 'MFA enroll is disabled for TOTP' }];
        return [200, { id: 'F2', type: 'totp', friendly_name: 'Phone',
                       totp: { qr_code: 'data:image/svg+xml;utf-8,<svg/>', secret: SECRET, uri: 'otpauth://totp/x?secret=' + SECRET } }];
      }
      if (r.path === '/auth/v1/factors/F2/challenge') return [200, { id: 'C9' }];
      if (r.path === '/auth/v1/factors/F2/verify') return r.body.code === '654321' ? [200, VERIFY_ANSWER] : [422, { msg: 'Invalid TOTP code' }];
      if (r.path === '/auth/v1/factors/F2' && r.method === 'DELETE') return mode === 'aal' ? [403, { error_code: 'insufficient_aal', msg: 'AAL2 required' }] : [200, { id: 'F2' }];
      if (r.path === '/auth/v1/user' && r.method === 'GET') {
        return [200, { id: 'u-1', factors: [{ id: 'F2', factor_type: 'totp', status: 'verified', friendly_name: 'Phone', secret: 'never' },
                                            { id: 'P1', factor_type: 'phone', status: 'verified' }] }];
      }
      return [500, {}];
    });
    seed(store);
    const before = JSON.stringify(Array.from(store.entries()).sort());
    const en = await w.flAuth.mfa.enroll('Phone');
    const after = JSON.stringify(Array.from(store.entries()).sort());
    check('enroll answers {id, qr_code, secret, uri}', en.id === 'F2' && en.secret === SECRET && en.qr_code.indexOf('data:image/svg+xml') === 0
      && en.uri.indexOf('otpauth://') === 0, JSON.stringify(Object.keys(en)));
    check('enroll body is {factor_type:totp, friendly_name}', JSON.stringify(reqs[0].body) === JSON.stringify({ factor_type: 'totp', friendly_name: 'Phone' }));
    check('storage keys and values identical before and after enroll', before === after);
    check('the secret is in no stored value', !Array.from(store.values()).some((v) => String(v).indexOf(SECRET) >= 0));
    check('the secret was never logged', !logs.some((l) => l.indexOf(SECRET) >= 0));
    mode = 'disabled';
    check('TOTP enroll disabled -> not_enabled', (await w.flAuth.mfa.enroll('Phone')).error === 'not_enabled');
    mode = 'ok';
    check('verifyEnroll with a wrong code -> wrong_code, nothing stored', (await w.flAuth.mfa.verifyEnroll('F2', '000000')).error === 'wrong_code'
      && store.get('fl_auth_token') === AAL1);
    const ve = await w.flAuth.mfa.verifyEnroll('F2', '654321');
    const vreq = reqs.filter((r) => r.path === '/auth/v1/factors/F2/verify').pop();
    check('verifyEnroll: verify body {challenge_id, code}', JSON.stringify(vreq.body) === JSON.stringify({ challenge_id: 'C9', code: '654321' }));
    check('verifyEnroll stores the aal2 session', ve.ok === true && store.get('fl_auth_token') === AAL2 && store.get('fl_auth_refresh') === 'R-aal2');
    const lf = await w.flAuth.mfa.listFactors();
    check('listFactors: TOTP only, {id, friendly_name, status}', JSON.stringify(lf) === JSON.stringify([{ id: 'F2', friendly_name: 'Phone', status: 'verified' }]),
      JSON.stringify(lf));
    const un = await w.flAuth.mfa.unenroll('F2');
    const del = reqs.filter((r) => r.method === 'DELETE').pop();
    check('unenroll sends DELETE /auth/v1/factors/F2 with Bearer', del && del.path === '/auth/v1/factors/F2' && del.bearer === AAL2 && un.ok === true);
    mode = 'aal';
    check('unenroll insufficient_aal -> reauth_needed', (await w.flAuth.mfa.unenroll('F2')).error === 'reauth_needed');
  });

  await scenario('(9) aal()', async () => {
    const { w, store } = makeWindow(() => [500, {}]);
    check('signed out -> null', w.flAuth.aal() === null);
    store.set('fl_auth_token', AAL2); check('aal2', w.flAuth.aal() === 'aal2');
    store.set('fl_auth_token', AAL1); check('aal1', w.flAuth.aal() === 'aal1');
    store.set('fl_auth_token', 'garbage-token'); check('garbage -> null', w.flAuth.aal() === null);
    store.set('fl_auth_token', 'a.%%%.b'); check('bad base64 -> null', w.flAuth.aal() === null);
    store.set('fl_auth_token', fakeJwt({ aal: 'AAL2' })); check('not exactly aal2 -> null', w.flAuth.aal() === null);
  });

  await scenario('(10) the default code prompt (mini_dom)', async () => {
    const doc = createDocument('<div class="host"></div>');
    let n = 0;
    const { w, store } = makeWindow((r) => {
      if (r.path === PW_PATH) return [200, grant([F1])];
      if (r.path.endsWith('/challenge')) { n++; return [200, { id: 'C' + n }]; }
      if (r.path.endsWith('/verify')) return [200, VERIFY_ANSWER];
      if (r.path.startsWith('/auth/v1/logout')) return [204, undefined];
      return [500, {}];
    }, { document: doc });
    // first sign-in: cancel
    const p1 = w.flAuth.signIn('pat@rivergate.test', 'x');
    for (let i = 0; i < 10; i++) await tick();
    const modal = doc.getElementById('fl-mfa-modal');
    const input = doc.getElementById('fl-mfa-code');
    check('the modal is mounted and open', modal && modal.classList.contains('open'));
    check('input autocomplete=one-time-code', input && input.getAttribute('autocomplete') === 'one-time-code');
    check('input inputmode=numeric, maxlength 6', input && input.getAttribute('inputmode') === 'numeric' && input.getAttribute('maxlength') === '6');
    check('Verify and Cancel buttons', !!doc.getElementById('fl-mfa-verify') && !!doc.getElementById('fl-mfa-cancel'));
    doc.getElementById('fl-mfa-cancel').click();
    const r1 = await p1;
    check('Cancel resolves null -> sign-in answers the error, nothing stored',
      r1.error === 'Two-step code needed to finish signing in.' && !store.get('fl_auth_token'), JSON.stringify(r1));
    check('the modal closes', !modal.classList.contains('open'));
    // second sign-in: the same modal is reused; a short code is refused, then a good one verifies
    const p2 = w.flAuth.signIn('pat@rivergate.test', 'x');
    for (let i = 0; i < 10; i++) await tick();
    check('the modal mounts once', doc.querySelectorAll('#fl-mfa-modal').length === 1 && doc.querySelectorAll('#fl-mfa-style').length === 1);
    input.value = '12';
    doc.getElementById('fl-mfa-verify').click();
    check('a short code is refused in the modal', modal.classList.contains('open')
      && doc.getElementById('fl-mfa-msg').textContent === 'Type the 6 digits from your authenticator app.');
    input.value = '123456';
    doc.getElementById('fl-mfa-verify').click();
    const r2 = await p2;
    check('Verify resolves the code -> aal2 stored', r2.access_token === AAL2 && store.get('fl_auth_token') === AAL2);
    check('no prompt without a document resolves null', await (async () => {
      const x = makeWindow((r) => (r.path === PW_PATH ? [200, grant([F1])] : r.path.endsWith('/challenge') ? [200, { id: 'C' }] : [204, undefined]));
      const rr = await x.w.flAuth.signIn('pat@rivergate.test', 'x');
      return rr.error === 'Two-step code needed to finish signing in.' && x.store.size === 0;
    })());
  });

  await scenario('(11) not configured, network, never throws', async () => {
    const u = makeWindow(() => [200, {}], { unconfigured: true });
    seed(u.store);
    const fa = u.w.flAuth;
    const outs = [await fa.changePassword('12345678'), await fa.signOutAll(), await fa.mfa.listFactors(),
                  await fa.mfa.enroll('x'), await fa.mfa.verifyEnroll('F', '123456'), await fa.mfa.unenroll('F')];
    check('every function answers not_configured', outs.every((o) => o && o.error === 'not_configured'), JSON.stringify(outs));
    check('and sent nothing', u.reqs.length === 0);
    const n = makeWindow(() => 'reject');
    seed(n.store);
    const nf = n.w.flAuth;
    const nouts = [await nf.changePassword('12345678'), await nf.mfa.listFactors(), await nf.mfa.enroll('x'),
                   await nf.mfa.verifyEnroll('F', '123456'), await nf.mfa.unenroll('F')];
    check('network failure answers network', nouts.every((o) => o && o.error === 'network'), JSON.stringify(nouts));
    const s = makeWindow((r) => (r.path === PW_PATH ? [200, grant([F1])] : 'reject'));
    const sr = await s.w.flAuth.signIn('pat@rivergate.test', 'x', { askCode: () => '123456' });
    check('challenge network failure: an error, nothing stored', !!sr.error && s.store.size === 0, JSON.stringify(sr));
    const t = makeWindow((r) => (r.path === PW_PATH ? [200, grant([F1])] : r.path.endsWith('/challenge') ? [200, { id: 'C' }] : [204, undefined]));
    const tr = await t.w.flAuth.signIn('pat@rivergate.test', 'x', { askCode: () => { throw new Error('boom'); } });
    check('a prompt that throws counts as cancel', tr.error === 'Two-step code needed to finish signing in.' && t.store.size === 0);
    let tries = 0;
    const m = makeWindow((r) => (r.path === PW_PATH ? [200, grant([F1])] : r.path.endsWith('/challenge') ? [200, { id: 'C' }]
      : r.path.endsWith('/verify') ? [422, { msg: 'Invalid' }] : [204, undefined]));
    const mr = await m.w.flAuth.signIn('pat@rivergate.test', 'x', { askCode: () => { tries++; return '000000'; } });
    check('endless wrong codes stop after 10 tries, nothing stored', tries === 10 && !!mr.error && m.store.size === 0, tries + ' ' + JSON.stringify(mr));
  });

  await scenario('(12) signOutAll with a stale token goes through the shared refresh first', async () => {
    const NEW = fakeJwt({ sub: 'u-1', aal: 'aal1', fresh: true });
    const REFRESH_PATH = '/auth/v1/token?grant_type=refresh_token';
    const logoutAnswer = (r) => (r.bearer === NEW ? [204, undefined] : [401, { msg: 'invalid JWT: token is expired' }]);
    // (a) the stored token is past fl_auth_exp; the refresh would succeed
    const a = makeWindow((r) => {
      if (r.path === REFRESH_PATH) return [200, { access_token: NEW, refresh_token: 'R-new', expires_in: 3600 }];
      if (r.path === '/auth/v1/logout?scope=global') return logoutAnswer(r);
      return [500, {}];
    });
    seed(a.store);
    a.store.set('fl_auth_exp', String(Date.now() - 10 * 60 * 1000));
    const ra = await a.w.flAuth.signOutAll();
    check('the refresh is sent first, with the stored refresh token', a.reqs[0] && a.reqs[0].path === REFRESH_PATH
      && a.reqs[0].body.refresh_token === 'R-seed', JSON.stringify(a.reqs.map((r) => r.path)));
    const ga = a.reqs.filter((r) => r.path === '/auth/v1/logout?scope=global');
    check('one global logout, carrying the refreshed Bearer', ga.length === 1 && ga[0].bearer === NEW);
    check('revoked:true, storage cleared', ra.ok === true && ra.revoked === true && a.store.size === 0, JSON.stringify(ra));
    // (b) the token looked fresh but the server refused it: refresh once, retry once
    const b = makeWindow((r) => {
      if (r.path === REFRESH_PATH) return [200, { access_token: NEW, refresh_token: 'R-new', expires_in: 3600 }];
      if (r.path === '/auth/v1/logout?scope=global') return logoutAnswer(r);
      return [500, {}];
    });
    seed(b.store);
    const rb = await b.w.flAuth.signOutAll();
    const gb = b.reqs.filter((r) => r.path === '/auth/v1/logout?scope=global');
    check('401 on a fresh-looking token: refresh, then one retry with the new Bearer',
      gb.length === 2 && gb[0].bearer === AAL1 && gb[1].bearer === NEW && rb.revoked === true && b.store.size === 0,
      JSON.stringify(b.reqs.map((r) => r.path)) + ' ' + JSON.stringify(rb));
    // (c) the refresh token is dead too: nothing could be revoked, and the answer says why (not "network")
    const c = makeWindow((r) => {
      if (r.path === REFRESH_PATH) return [400, { error: 'invalid_grant' }];
      if (r.path === '/auth/v1/logout?scope=global') return logoutAnswer(r);
      return [500, {}];
    });
    seed(c.store);
    c.store.set('fl_auth_exp', String(Date.now() - 10 * 60 * 1000));
    const rc = await c.w.flAuth.signOutAll();
    check('dead session: revoked:false, reason session_expired, storage cleared',
      rc.ok === true && rc.revoked === false && rc.reason === 'session_expired' && c.store.size === 0, JSON.stringify(rc));
    // (d) the network is down: reason network
    const d = makeWindow(() => 'reject');
    seed(d.store);
    const rd = await d.w.flAuth.signOutAll();
    check('network down: revoked:false, reason network', rd.revoked === false && rd.reason === 'network', JSON.stringify(rd));
    // (e)-(g) V1-1: the session is alive but the refresh fails for a TEMPORARY reason (503, 429, or the request
    // rejects) and the logout refuses the expired token with 401. No refresh gave a verdict, so the answer is
    // 'network' (the other devices could not be reached), never 'session_expired'.
    const temp = [['503', [503, { msg: 'unavailable' }]], ['429', [429, { msg: 'slow down' }]], ['reject', 'reject']];
    for (const [label, answer] of temp) {
      const e = makeWindow((r) => {
        if (r.path === REFRESH_PATH) return answer;
        if (r.path === '/auth/v1/logout?scope=global') return logoutAnswer(r);
        return [500, {}];
      });
      seed(e.store);
      e.store.set('fl_auth_exp', String(Date.now() - 10 * 60 * 1000));
      const re = await e.w.flAuth.signOutAll();
      const refreshes = e.reqs.filter((r) => r.path === REFRESH_PATH).length;
      check('refresh ' + label + ' + logout 401: revoked:false, reason network (not session_expired)',
        re.ok === true && re.revoked === false && re.reason === 'network', JSON.stringify(re));
      check('refresh ' + label + ': the refresh was tried before and after the 401, local sign-out still runs',
        refreshes === 2 && e.store.size === 0, refreshes + ' ' + JSON.stringify([...e.store.keys()]));
    }
  });

  await scenario('(13) verify answers that are not a wrong code', async () => {
    // 429 then 200: the prompt is told to wait, not that the code was wrong
    let v = 0;
    const a = makeWindow((r) => {
      if (r.path === PW_PATH) return [200, grant([F1])];
      if (r.path.endsWith('/challenge')) return [200, { id: 'C' + (++v) }];
      if (r.path.endsWith('/verify')) return v === 1 ? [429, { error_code: 'over_request_rate_limit', msg: 'Too many requests' }] : [200, VERIFY_ANSWER];
      return [204, undefined];
    });
    const states = [];
    const ra = await a.w.flAuth.signIn('pat@rivergate.test', 'x', { askCode: (st) => { states.push(plain(st)); return '123456'; } });
    check('429: the retry prompt says wait, not wrong code',
      states[1] && states[1].error === 'Too many tries. Wait a minute, then try again.', states[1] && states[1].error);
    check('429 then a good verify: aal2 stored', ra.access_token === AAL2 && a.store.get('fl_auth_token') === AAL2);
    // 401: the half session has run out; stop, revoke it, store nothing
    let asked = 0;
    const b = makeWindow((r) => {
      if (r.path === PW_PATH) return [200, grant([F1])];
      if (r.path.endsWith('/challenge')) return [200, { id: 'C1' }];
      if (r.path.endsWith('/verify')) return [401, { msg: 'invalid JWT' }];
      if (r.path.startsWith('/auth/v1/logout')) return [204, undefined];
      return [500, {}];
    });
    const rb = await b.w.flAuth.signIn('pat@rivergate.test', 'x', { askCode: () => { asked++; return '123456'; } });
    await tick();
    check('401: asked once, an error, nothing stored', asked === 1 && rb.error === 'The sign-in took too long. Sign in again.'
      && b.store.size === 0, asked + ' ' + JSON.stringify(rb));
    check('401: the half session is revoked', b.reqs.some((r) => r.path === '/auth/v1/logout?scope=local' && r.bearer === AAL1));
    // 400 still means a wrong code
    let n = 0;
    const c = makeWindow((r) => {
      if (r.path === PW_PATH) return [200, grant([F1])];
      if (r.path.endsWith('/challenge')) return [200, { id: 'C' + (++n) }];
      if (r.path.endsWith('/verify')) return n === 1 ? [400, { msg: 'Invalid TOTP code entered' }] : [200, VERIFY_ANSWER];
      return [204, undefined];
    });
    const cs = [];
    await c.w.flAuth.signIn('pat@rivergate.test', 'x', { askCode: (st) => { cs.push(plain(st)); return '123456'; } });
    check('400: wrong-code words', cs[1] && cs[1].error === 'That code did not work. Check the time on your phone and try again.');
    // verifyEnroll: 429 -> rate_limited, not wrong_code
    let mode = 429;
    const d = makeWindow((r) => {
      if (r.path === '/auth/v1/factors/F2/challenge') return [200, { id: 'C9' }];
      if (r.path === '/auth/v1/factors/F2/verify') return [mode, { msg: 'x' }];
      return [500, {}];
    });
    seed(d.store);
    check('verifyEnroll 429 -> rate_limited', (await d.w.flAuth.mfa.verifyEnroll('F2', '123456')).error === 'rate_limited');
    mode = 422;
    check('verifyEnroll 422 -> wrong_code', (await d.w.flAuth.mfa.verifyEnroll('F2', '123456')).error === 'wrong_code');
  });

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
