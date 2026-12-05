#!/usr/bin/env node
/* tests/w3_11_account_page.test.js — W3-11: the standalone Account page (account/index.html + account/account.js).

   Plain node, no network:   node tests/w3_11_account_page.test.js     (exit 1 on any failure)

   The page's own body is drawn into the test document (tests/mini_dom.js) and account.js runs against a stubbed
   window.flAuth that records every call. Every token, secret and address below is made up.

   What it proves:
     1  signed out: "Sign in to the Command Center first" with a link to ../
     2  signed in: the four sections render; the email is shown escaped; two-step on/off is read from the factors
     3  change password: mismatch and short refused without a call; success; reauth_needed words; a hostile server
        message is shown as text (no element is created from it)
     4  sign out everywhere: a confirm step first; the "up to an hour" sentence; the revoked:false sentence
     5  two-step set-up: a data:image/svg+xml QR becomes an <img>; any other QR is refused (no <img>); the secret is
        text; verify sends the code; not_enabled words; remove calls unenroll and maps reauth_needed
     6  the page's source: loads ../shared/fl-auth.js and account.js with a ?v= stamp, reuses ../styles.css, holds
        no key and calls no FL API
     7  one enrolment at a time: Set up is hidden and disabled while the code box is open, a second click starts
        nothing, the factor list is re-read so an unfinished set-up shows with Remove, a failed start shows the button
        again; signOutAll's session_expired reason and verifyEnroll's rate_limited answer get their own words */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createDocument } = require('./mini_dom');

const ROOT = path.resolve(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'account', 'index.html'), 'utf8');
const SRC = fs.readFileSync(path.join(ROOT, 'account', 'account.js'), 'utf8');

function bodyHtml() {
  const m = /<body>([\s\S]*)<\/body>/.exec(HTML);
  return m[1].replace(/<script[\s\S]*?<\/script>/g, '');
}

const HOSTILE = '<img src=x onerror=alert(1)>';

function stubAuth(o) {
  o = o || {};
  const calls = [];
  const rec = (name, ret) => (...a) => { calls.push([name].concat(a)); return Promise.resolve(typeof ret === 'function' ? ret(...a) : ret); };
  const flAuth = {
    token: () => (o.signedIn === false ? null : 'made-up-token'),
    email: () => (o.email !== undefined ? o.email : 'pat@rivergate.test'),
    aal: () => o.aal || 'aal1',
    changePassword: rec('changePassword', o.changePassword || { ok: true }),
    signOutAll: rec('signOutAll', o.signOutAll || { ok: true, revoked: true }),
    mfa: {
      listFactors: rec('listFactors', typeof o.factors === 'function' ? o.factors : (o.factors || [])),
      enroll: rec('enroll', o.enroll || { id: 'F2', qr_code: 'data:image/svg+xml;utf-8,%3Csvg%2F%3E', secret: 'MADEUPSECRET', uri: 'otpauth://x' }),
      verifyEnroll: rec('verifyEnroll', o.verifyEnroll || { ok: true }),
      unenroll: rec('unenroll', o.unenroll || { ok: true }),
    },
  };
  return { flAuth, calls };
}

const tick = () => new Promise((r) => setImmediate(r));
async function settle() { for (let i = 0; i < 12; i++) await tick(); }

async function boot(o) {
  const doc = createDocument(bodyHtml());
  const { flAuth, calls } = stubAuth(o);
  const w = { document: doc, flAuth, console, setTimeout, clearTimeout, Promise, Date };
  w.window = w;
  vm.createContext(w);
  vm.runInContext(SRC, w, { filename: 'account/account.js' });
  await settle();
  return { doc, w, calls, $: (id) => doc.getElementById(id) };
}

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

const SIGNED_OUT_ALL = 'Every device has been signed out. A device that is open right now can keep working for up to an hour, until its current pass runs out.';
const SIGNED_OUT_LOCAL = 'This browser is signed out, but the other devices could not be reached. Try again when you are back online.';

(async () => {
  await scenario('(1) signed out', async () => {
    const { doc, calls } = await boot({ signedIn: false });
    const root = doc.getElementById('acct-root');
    check('the heading', root.textContent.indexOf('Sign in to the Command Center first') >= 0);
    const a = root.querySelector('a');
    check('a link to ../', a && a.getAttribute('href') === '../');
    check('no section rendered and no call made', !doc.getElementById('acct-pw') && calls.length === 0);
  });

  await scenario('(2) signed in: four sections', async () => {
    const { doc, $, calls } = await boot({ email: '<b>pat</b>@rivergate.test', factors: [] });
    check('four sections', ['acct-who', 'acct-pw', 'acct-out', 'acct-mfa'].every((id) => !!$(id)));
    check('signed in as the email, escaped', $('acct-email').textContent === '<b>pat</b>@rivergate.test'
      && $('acct-email').querySelectorAll('b').length === 0);
    check('two-step: off with no factor', $('acct-mfa-state').textContent === 'Two-step sign-in: off', $('acct-mfa-state').textContent);
    check('listFactors was read', calls.some((c) => c[0] === 'listFactors'));
    const on = await boot({ factors: [{ id: 'F1', friendly_name: HOSTILE, status: 'verified' }], aal: 'aal2' });
    check('two-step: on with a verified factor', on.$('acct-mfa-state').textContent.indexOf('Two-step sign-in: on') === 0, on.$('acct-mfa-state').textContent);
    check('a hostile factor name is escaped (no element made)', on.$('acct-factors').querySelectorAll('img').length === 0
      && on.$('acct-factors').textContent.indexOf(HOSTILE) >= 0);
    check('the set-up button is hidden when a factor is active', on.$('acct-mfa-start').className.indexOf('hide') >= 0);
  });

  await scenario('(3) change password', async () => {
    let b = await boot();
    b.$('acct-pw1').value = 'abcdefgh'; b.$('acct-pw2').value = 'abcdefgX';
    b.$('acct-pw-go').click(); await settle();
    check('mismatch refused, no call', b.$('acct-pw-msg').textContent === 'The two passwords do not match.' && !b.calls.some((c) => c[0] === 'changePassword'));
    b.$('acct-pw1').value = 'short'; b.$('acct-pw2').value = 'short';
    b.$('acct-pw-go').click(); await settle();
    check('short refused, no call', b.$('acct-pw-msg').textContent === 'Password must be at least 8 characters.' && !b.calls.some((c) => c[0] === 'changePassword'));
    b.$('acct-pw1').value = 'abcdefgh'; b.$('acct-pw2').value = 'abcdefgh';
    b.$('acct-pw-go').click(); await settle();
    check('success says Password changed.', b.$('acct-pw-msg').textContent === 'Password changed.');
    check('the new password went to changePassword', JSON.stringify(b.calls.find((c) => c[0] === 'changePassword')) === JSON.stringify(['changePassword', 'abcdefgh']));
    b = await boot({ changePassword: { error: 'reauth_needed' } });
    b.$('acct-pw1').value = 'abcdefgh'; b.$('acct-pw2').value = 'abcdefgh';
    b.$('acct-pw-go').click(); await settle();
    check('reauth_needed words', b.$('acct-pw-msg').textContent === 'For safety, sign out, sign back in, then change your password straight away.');
    b = await boot({ changePassword: { error: HOSTILE } });
    b.$('acct-pw1').value = 'abcdefgh'; b.$('acct-pw2').value = 'abcdefgh';
    b.$('acct-pw-go').click(); await settle();
    check('a hostile server message is shown as text', b.$('acct-pw-msg').textContent.indexOf(HOSTILE) >= 0
      && b.$('acct-pw-msg').querySelectorAll('img').length === 0 && b.doc.querySelectorAll('img').length === 0);
    check('and is escaped in the markup', b.$('acct-pw-msg').innerHTML.indexOf('&lt;img') >= 0, b.$('acct-pw-msg').innerHTML);
    // fl-auth.js hands back pre-escaped text: it reads as plain words, and still makes no element
    b = await boot({ changePassword: { error: '&lt;img src=x&gt; &amp; it&#39;s' } });
    b.$('acct-pw1').value = 'abcdefgh'; b.$('acct-pw2').value = 'abcdefgh';
    b.$('acct-pw-go').click(); await settle();
    check('pre-escaped text reads as plain words', b.$('acct-pw-msg').textContent === 'Could not change the password: <img src=x> & it\'s'
      && b.doc.querySelectorAll('img').length === 0, b.$('acct-pw-msg').textContent);
  });

  await scenario('(4) sign out everywhere', async () => {
    let b = await boot();
    check('the confirm row starts hidden', b.$('acct-out-confirm').className.indexOf('hide') >= 0);
    b.$('acct-out-go').click(); await settle();
    check('first click asks to confirm, no call yet', b.$('acct-out-confirm').className.indexOf('hide') < 0 && !b.calls.some((c) => c[0] === 'signOutAll'));
    b.$('acct-out-yes').click(); await settle();
    check('signOutAll called once', b.calls.filter((c) => c[0] === 'signOutAll').length === 1);
    check('the "up to an hour" sentence', b.$('acct-notice').textContent === SIGNED_OUT_ALL, b.$('acct-notice').textContent);
    b = await boot({ signOutAll: { ok: true, revoked: false } });
    b.$('acct-out-go').click(); b.$('acct-out-yes').click(); await settle();
    check('the revoked:false sentence', b.$('acct-notice').textContent === SIGNED_OUT_LOCAL, b.$('acct-notice').textContent);
    b = await boot();
    b.$('acct-out-go').click(); b.$('acct-out-no').click(); await settle();
    check('"Keep me signed in" backs out with no call', !b.calls.some((c) => c[0] === 'signOutAll') && b.$('acct-out-confirm').className.indexOf('hide') >= 0);
    check('both sentences are in the page source', SRC.indexOf('to an hour, until its current pass runs out.') >= 0
      && SRC.indexOf('could not be reached. Try again when ') >= 0);
  });

  await scenario('(5) two-step set-up and removal', async () => {
    let b = await boot();
    b.$('acct-mfa-go').click(); await settle();
    const imgs = b.$('acct-qr-slot').querySelectorAll('img');
    check('a data:image/svg+xml QR is shown as an <img>', imgs.length === 1 && imgs[0].getAttribute('src').indexOf('data:image/svg+xml') === 0);
    check('the secret is shown as text', b.$('acct-secret').textContent === 'MADEUPSECRET');
    b.$('acct-code').value = '12345';
    b.$('acct-code-go').click(); await settle();
    check('a short code is refused without a call', !b.calls.some((c) => c[0] === 'verifyEnroll'));
    b.$('acct-code').value = '123 456';
    b.$('acct-code-go').click(); await settle();
    check('verifyEnroll gets the factor and the code', JSON.stringify(b.calls.find((c) => c[0] === 'verifyEnroll')) === JSON.stringify(['verifyEnroll', 'F2', '123456']));
    check('success words', b.$('acct-mfa-msg').textContent.indexOf('Two-step sign-in is on.') === 0);

    for (const bad of ['https://evil.example.test/qr.svg', 'javascript:alert(1)', 'data:text/html,<script>1</script>', HOSTILE, '']) {
      b = await boot({ enroll: { id: 'F3', qr_code: bad, secret: 'MADEUPSECRET2', uri: 'otpauth://y' } });
      b.$('acct-mfa-go').click(); await settle();
      check('a non-data QR is refused (no <img>): ' + JSON.stringify(bad).slice(0, 40), b.doc.querySelectorAll('img').length === 0
        && b.$('acct-secret').textContent === 'MADEUPSECRET2');
    }

    b = await boot({ enroll: { error: 'not_enabled' } });
    b.$('acct-mfa-go').click(); await settle();
    check('not_enabled words', b.$('acct-mfa-msg').textContent === 'Two-step sign-in is not turned on for this service yet.');

    b = await boot({ factors: [{ id: 'F1', friendly_name: 'Phone', status: 'verified' }], unenroll: { error: 'reauth_needed' } });
    const rm = b.$('acct-factors').querySelector('[data-remove]');
    check('a Remove button per factor, carrying its id', rm && rm.getAttribute('data-remove') === 'F1');
    rm.click(); await settle();
    check('Remove calls unenroll with the id', JSON.stringify(b.calls.find((c) => c[0] === 'unenroll')) === JSON.stringify(['unenroll', 'F1']));
    check('reauth_needed on remove says what to do', b.$('acct-mfa-msg').textContent.indexOf('For safety, sign out, sign back in with your code') === 0);
  });

  await scenario('(6) the page source', async () => {
    check('loads ../shared/fl-auth.js with a stamp', /<script src="\.\.\/shared\/fl-auth\.js\?v=[\w.-]+"><\/script>/.test(HTML));
    check('loads account.js with a stamp', /<script src="account\.js\?v=[\w.-]+"><\/script>/.test(HTML));
    check('reuses ../styles.css', HTML.indexOf('href="../styles.css"') >= 0);
    check('holds no key', !/sb_publishable_|anon\s*:|apikey/i.test(HTML + SRC));
    check('calls no API itself (no fetch, no flApi)', !/\bfetch\(|flApi|\/api\//.test(SRC));
    check('every innerHTML in account.js is fixed markup or esc()', !/innerHTML\s*=\s*[^'";]*\b(r|v|f|res|err)\.(error|secret|qr_code|msg)/.test(SRC));
  });

  await scenario('(7) one enrolment at a time; the honest words for the new answers', async () => {
    let held = [];
    let b = await boot({ factors: () => held, enroll: () => { held = [{ id: 'F2', friendly_name: 'Authenticator', status: 'unverified' }];
      return { id: 'F2', qr_code: 'data:image/svg+xml;utf-8,%3Csvg%2F%3E', secret: 'MADEUPSECRET', uri: 'otpauth://x' }; } });
    const lists0 = b.calls.filter((c) => c[0] === 'listFactors').length;
    b.$('acct-mfa-go').click();
    b.$('acct-mfa-go').click();
    await settle();
    check('a double click starts one enrolment', b.calls.filter((c) => c[0] === 'enroll').length === 1);
    check('Set up is hidden while the code box is open', b.$('acct-mfa-start').className.indexOf('hide') >= 0 && b.$('acct-mfa-go').disabled === true);
    b.$('acct-mfa-go').click(); await settle();
    check('a click on the hidden button still starts nothing', b.calls.filter((c) => c[0] === 'enroll').length === 1);
    check('the factor list is re-read after enroll', b.calls.filter((c) => c[0] === 'listFactors').length > lists0);
    const rm = b.$('acct-factors').querySelector('[data-remove]');
    check('the unfinished set-up is listed with Remove', rm && rm.getAttribute('data-remove') === 'F2'
      && b.$('acct-factors').textContent.indexOf('Set-up not finished') >= 0);
    const name = (b.calls.find((c) => c[0] === 'enroll') || [])[1] || '';
    check('the friendly name carries the time, not only the date', /^Authenticator \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(name), name);
    held = [];
    rm.click(); await settle();
    check('removing the open set-up closes the code box and shows Set up again', b.$('acct-enroll').className === 'hide'
      && b.$('acct-mfa-start').className.indexOf('hide') < 0 && b.$('acct-mfa-go').disabled === false);
    b = await boot({ enroll: { error: 'not_enabled' } });
    b.$('acct-mfa-go').click(); await settle();
    check('a failed start shows Set up again', b.$('acct-mfa-start').className.indexOf('hide') < 0 && b.$('acct-mfa-go').disabled === false);
    b = await boot({ verifyEnroll: { error: 'rate_limited' } });
    b.$('acct-mfa-go').click(); await settle();
    b.$('acct-code').value = '123456'; b.$('acct-code-go').click(); await settle();
    check('rate_limited on verify says wait', b.$('acct-mfa-msg').textContent === 'Too many tries. Wait a minute, then try again.', b.$('acct-mfa-msg').textContent);
    b = await boot({ signOutAll: { ok: true, revoked: false, reason: 'session_expired' } });
    b.$('acct-out-go').click(); b.$('acct-out-yes').click(); await settle();
    check('an expired sign-in is not blamed on the network', b.$('acct-notice').textContent ===
      'This browser is signed out, but your sign-in had already run out, so the other devices could not be signed out. Sign in again, then repeat this.',
      b.$('acct-notice').textContent);
  });

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
