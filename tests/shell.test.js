'use strict';
/* The board's frame (shared/fl-shell.js), the look (shared/fl-theme.js) and the Social Accounts tile. Plain node. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
let bad = 0, good = 0;
const ok = (c, m) => { if (c) good++; else { bad++; console.log('FAIL: ' + m); } };

const win = { document: { addEventListener() {}, getElementById: () => null } }; win.window = win;
vm.runInContext(read('shared/fl-shell.js'), vm.createContext(win));
const S = win.flShell;
const base = { figures: 'ok', rulesShown: true, rentShown: true, factsShown: true, factsState: 'ok',
  rent: { units_occupied: 5, units_total: 6 },
  rules: { liquidity: { value: 69800, threshold: 500000, status: 'RED' }, dscr: { value: 1.33, threshold: 1.25, status: 'YELLOW' }, ltv: { value: 0.57, threshold: 0.65, status: 'GREEN' } } };

let g = S.gaugeList(base);
ok(g.length === 4 && g[0].big === '5 of 6' && g[0].sub === '1 door empty', 'doors rented');
ok(g[1].red && /^Needs action/.test(g[1].sub), 'a red rule is red and says so in words');
ok(!g[2].red && /^Worth a look/.test(g[2].sub) && !g[3].red && /^On track/.test(g[3].sub), 'yellow and green are not red');
g = S.gaugeList(Object.assign({}, base, { rules: {}, rent: { units_occupied: null, units_total: 0 } }));
ok(g.every((x) => x.big === '—' && x.part === null && !x.red), 'an unknown figure is a dash on an empty dial');
ok(S.gaugeList(Object.assign({}, base, { rules: {}, figures: 'refused' }))[1].sub === 'Not shared with you', 'a refusal says so');
ok(S.gaugeList({ rulesShown: false, rentShown: false }).length === 0, 'no gauges for figures this person has no tile for');

const week = (d, r, n) => ({ week_of: d, revenue: r, noi: n });
const chart = S.moneyChart(Object.assign({}, base, { trend: [week('2026-12-11', 6000, 4500), week('2026-12-18', 0, -200)] }));
ok(/You kept \$4\.3K over 2 weeks, before loan payments/.test(chart), 'money kept is in minus out');
ok(/<table>/.test(chart) && (chart.match(/<tr>/g) || []).length === 3, 'the same numbers are in a table');
ok(/more went out than came in/.test(S.moneyChart(Object.assign({}, base, { trend: [week('2026-12-11', 0, -900)] }))), 'a loss is said plainly');
ok(/No bank activity/.test(S.moneyChart(Object.assign({}, base, { trend: [] }))), 'no activity draws no chart');

const own = S.ownChart(Object.assign({}, base, { facts: [{ entity_code: '<b>A', asset_value: 100000, loan_balance: 120000 }, { entity_code: 'B', asset_value: 50000, loan_balance: null }] }));
ok(/more than its value/.test(own) && /1 company is missing a figure/.test(own), 'owing more than the value, and a missing figure, are both said');
ok(own.indexOf('<b><b>A') < 0 && own.indexOf('&#60;b&#62;A') > 0, 'names are escaped');

const store = {}, attrs = {};
const tw = { localStorage: { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = v; } }, addEventListener() {},
  document: { documentElement: { setAttribute: (k, v) => { attrs[k] = v; } }, querySelector: () => null } };
tw.window = tw; vm.runInContext(read('shared/fl-theme.js'), vm.createContext(tw));
ok(attrs['data-theme'] === 'light', 'light unless chosen'); tw.flTheme.set('dark');
ok(attrs['data-theme'] === 'dark' && store.fl_theme === 'dark', 'dark is kept');

const social = read('layers/social-accounts/artifact/index.html');
ok(!/fetch\(/.test(social) && /type="password"/.test(social), 'the Buffer key is typed hidden and goes through the shared API client');
ok(!/POST', '\/api\/social\/posts|localStorage/.test(social), 'the page has no way to post and keeps no key');
ok(/id="drophome"/.test(read('index.html')) && read('index.html').indexOf('drophome') < read('index.html').indexOf('id="head"'), 'the drop box is at the top of the board');
['document-navigator', 'sign'].forEach((t) => { const h = read('layers/' + t + '/artifact/index.html'); const box = h.indexOf(t === 'sign' ? 'id="sign-drop"' : 'id="quinn-box"');
  ok(box > 0 && box < h.indexOf('preview-banner'), t + ': its own drop box comes first'); });
console.log(good + ' passed, ' + bad + ' failed'); process.exit(bad ? 1 : 0);
