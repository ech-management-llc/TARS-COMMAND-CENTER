'use strict';
/* tests/w5_html_scan.test.js — the regex-free HTML scanning helpers in tests/_html_scan.js, which the wave 5 tests
   use to find inline scripts, strip scripts from body markup, look for inline handlers and read script hosts.
   Covers upper-case tags, '</script >' end tags, attributes, nested and unclosed tags, on* detection with an
   allow-list, and URL hosts. Made-up markup only. */
const H = require('./_html_scan');

let passed = 0, failed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('  FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
function section(t) { console.log(t); }

section('1. scriptBlocks / inlineScriptBodies');
{
  const html = '<p>a</p><script>one()</script><SCRIPT type="module">two()</SCRIPT ><script src="x.js?v=1"></script>' +
    '<Script\n data-x=\'y\'>three()</script\t>';
  const b = H.scriptBlocks(html);
  eq(b.map((x) => x.body), ['one()', 'two()', '', 'three()'], 'every script body, any case, whitespace before > in the end tag');
  eq(b.map((x) => x.src), [null, null, 'x.js?v=1', null], 'src read from the attributes');
  eq(b[1].attrs, [{ name: 'type', value: 'module' }], 'attributes are read, names lower-cased');
  eq(b[3].attrs, [{ name: 'data-x', value: 'y' }], 'single-quoted attribute after a newline');
  eq(H.inlineScriptBodies(html), ['one()', 'two()', 'three()'], 'inline bodies are the ones with no src');
  eq(H.inlineScriptBodies('<script async src=a.js></script><script>x</script>'), ['x'], 'bare src value counts as src');
  eq(H.inlineScriptBodies('<script>if (a < b && "</div>") go();</script>'), ['if (a < b && "</div>") go();'], 'other end tags inside a body do not end it');
  eq(H.inlineScriptBodies('<script>var s = "<script>";</script>tail'), ['var s = "<script>";'], 'a <script> string inside a body: the first end tag ends it');
  eq(H.scriptBlocks('<script>never closed').map((x) => [x.body, x.closed]), [['never closed', false]], 'an unclosed script runs to the end');
  eq(H.scriptBlocks('<scripts>no</scripts><scriptx>no</scriptx>').length, 0, '<scripts> and <scriptx> are not script tags');
  eq(H.scriptBlocks('<script>a</scriptx>b</script>').map((x) => x.body), ['a</scriptx>b'], '</scriptx> is not an end tag');
  eq(H.scriptBlocks('').length, 0, 'empty text, no scripts');
}

section('2. scriptTags (every opening tag, also inside another script)');
{
  const html = '<script>var t = \'<SCRIPT SRC="https://cdn.example.test/a.js">\';</script><script src=/b.js></script>';
  eq(H.scriptTags(html).map((t) => t.src), [null, 'https://cdn.example.test/a.js', '/b.js'], 'a script tag written inside a script body is found');
}

section('3. stripScripts');
{
  eq(H.stripScripts('a<script>x</script>b'), 'ab', 'a plain script is removed');
  eq(H.stripScripts('a<SCRIPT type="x">x</SCRIPT >b<script\n>y</script\n>c'), 'abc', 'upper case and whitespace before > are removed');
  eq(H.stripScripts('a<scr<script>x</script>ipt>alert(1)</script>b'), 'ab', 'a script rebuilt by the first removal is removed too');
  eq(H.stripScripts('a<script>never closed <div id="x"></div>'), 'a', 'an unclosed script takes the rest of the text with it');
  eq(H.stripScripts('<p id="k">keep</p>'), '<p id="k">keep</p>', 'markup with no script is unchanged');
  for (const s of ['<sCrIpT>x</ScRiPt>', '<<script>script>x</script>', '<script<script>>', '<script>a</script >b<SCRIPT>c']) {
    ok(H.stripScripts(s).toLowerCase().indexOf('<script') < 0, 'no <script survives: ' + JSON.stringify(s));
  }
}

section('4. tags / hasInlineHandler (allow-list)');
{
  eq(H.tags('<!-- <b onclick="x"> --><div id="a" class=\'b\' hidden><img src=x.png alt="a > b">').map((t) => [t.name, t.attrs.map((a) => a.name)]),
    [['div', ['id', 'class', 'hidden']], ['img', ['src', 'alt']]], 'tags, attributes, a quoted > and a comment are handled');
  ok(H.hasInlineHandler('<button onclick="go()">x</button>'), 'onclick is caught');
  ok(H.hasInlineHandler('<IMG SRC=x ONERROR=alert(1)>'), 'upper case, bare value');
  ok(H.hasInlineHandler('<a href="#" \n  onMouseOver = \'x\'>'), 'mixed case with spaces around =');
  ok(H.hasInlineHandler('<div><span><b onfocus>x</b></span></div>'), 'nested, value-less');
  ok(!H.hasInlineHandler('<div data-on="x" title="onclick=go()" class="online">'), 'on inside values or other names is not a handler');
  ok(!H.hasInlineHandler('<button onclick="go()">', ['onclick']) && H.hasInlineHandler('<button onclick="go()" onblur="x">', ['onclick']),
    'the allow-list allows only the names it lists');
  ok(!H.hasInlineHandler('<button ONCLICK="go()">', ['OnClick']), 'the allow-list is case-insensitive');
  ok(!H.hasInlineHandler('<script>if (a <b onclick="x") y();</script><p>'), 'script text is not read as tags');
  ok(!H.hasInlineHandler('<on>x</on>'), 'a tag named on is not a handler attribute');
}

section('5. inlineHandlerNames (markup in any text, also inside JavaScript strings)');
{
  eq(H.inlineHandlerNames('h += \'<img src=x onerror="go()">\';'), ['onerror'], 'double-quoted handler in a JS string');
  eq(H.inlineHandlerNames('h += "<b onclick=\\"go()\\">";'), ['onclick'], 'escaped quote');
  eq(H.inlineHandlerNames("x = '<i onLoad=\\'z\\'>'"), ['onload'], 'escaped single quote, mixed case');
  eq(H.inlineHandlerNames('<img src=x onerror=alert(1)>'), ['onerror'], 'bare value');
  eq(H.inlineHandlerNames('<a onclick = "x">'), ['onclick'], 'spaces around =');
  eq(H.inlineHandlerNames('opts.onSent(deal); var b = { onSent: function () {} }; el.onclick = go;'), [],
    'property calls, object keys and assignments to a property are not markup handlers');
  eq(H.inlineHandlerNames('<p once="1">'), ['once'], 'any on* attribute name counts (conservative, as the old pattern was)');
  eq(H.inlineHandlerNames('<img onerror="a" onclick="b">', ['onerror']), ['onclick'], 'the allow-list removes only what it lists');
  eq(H.inlineHandlerNames('<img ONERROR="a">', ['onError']), [], 'the allow-list is case-insensitive');
}

section('6. scriptSrcHosts / hostTokens / hostIsOrUnder');
{
  const base = 'https://board.example.test/layers/x/artifact/index.html';
  eq(H.scriptSrcHosts('<script src="../../../shared/a.js?v=1"></script><SCRIPT SRC="https://CDN.Plaid.com/link.js"></SCRIPT >' +
    '<script src=//evil.example.test/x.js></script><script src="https://board.example.test.evil.test/a.js"></script><script>inline()</script>', base),
    ['board.example.test', 'cdn.plaid.com', 'evil.example.test', 'board.example.test.evil.test'], 'relative, upper case, protocol-relative and look-alike hosts');
  eq(H.scriptSrcHosts('<script src="http://[bad"></script>', base), ['(invalid)'], 'an unparseable src is reported, not skipped');
  eq(H.hostTokens('Load cdn.plaid.com. Then (https://Sandbox.Plaid.com/x) and plaid.company.test, v1.2'),
    ['cdn.plaid.com', 'sandbox.plaid.com', 'plaid.company.test', 'v1.2'], 'host-shaped words, lower-cased, trailing dot trimmed');
  ok(H.hostIsOrUnder('cdn.plaid.com', 'plaid.com') && H.hostIsOrUnder('PLAID.COM', 'plaid.com'), 'a subdomain and the domain itself match');
  ok(!H.hostIsOrUnder('notplaid.com', 'plaid.com') && !H.hostIsOrUnder('plaid.com.evil.test', 'plaid.com') && !H.hostIsOrUnder('plaid.company.test', 'plaid.com'),
    'look-alikes do not match');
  ok(H.hostTokens('<script src="https://cdn.plaid.com/link/v2/stable/link-initialize.js"></script>').some((h) => H.hostIsOrUnder(h, 'plaid.com')),
    'the Plaid script tag is caught by the host words');
}

console.log('\nw5_html_scan: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
