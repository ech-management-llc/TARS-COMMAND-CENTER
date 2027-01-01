/* fl-theme.js — light or dark, chosen once per browser. Loaded in the head of every page, before it
   draws, so nothing flashes the wrong colors. Light unless the person picked dark. */
(function () {
  'use strict';
  var KEY = 'fl_theme', root = document.documentElement;
  function get() { try { return localStorage.getItem(KEY) === 'dark' ? 'dark' : 'light'; } catch (e) { return 'light'; } }
  function apply() {
    var t = get();
    root.setAttribute('data-theme', t);
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', t === 'dark' ? '#0c2a22' : '#123c31');
  }
  function set(t) {
    try { localStorage.setItem(KEY, t === 'dark' ? 'dark' : 'light'); } catch (e) {}
    apply();
  }
  apply();
  window.addEventListener('storage', function (e) { if (!e || e.key === null || e.key === KEY) apply(); });
  window.flTheme = { get: get, set: set };
})();
