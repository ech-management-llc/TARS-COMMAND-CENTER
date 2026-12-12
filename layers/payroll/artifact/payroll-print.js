/* payroll-print.js — the paper sheet the browser prints (W5-14).

   buildSheet(pages, doc) draws the server's print pages as one #pay-print-sheet: a .pp-page per page, 8.5in by
   11in, and each item an absolutely positioned span placed in inches (inchesStyle). The text goes in through
   textContent only. A line item (the signature) gets a bottom rule; an outline item (the alignment test page)
   gets a dashed box and its label, and an alignment page gets a large diagonal watermark.

   A print-only style hides everything except the sheet and sets the page to US Letter with no margin, so the
   boxes land where the template says on pre-printed stock (print at Actual size, 100%).

   clearSheet(doc) removes the sheet, so no payee or amount stays on the page after the person confirms. Nothing
   is written to localStorage, sessionStorage, tile state or the service-worker cache.

   UMD: window.FLPayrollPrint in the page, module.exports under node. */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.FLPayrollPrint = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  var SHEET_ID = 'pay-print-sheet';
  var STYLE_ID = 'pay-print-style';
  // Courier New advances 0.6 of the font size per character. The server's fit and star fill
  // (src/services/check_render.py _CHAR_EM) assume exactly this, so the two are pinned by tests.
  var FONT_CHAR_EM = 0.6;
  var PRINT_CSS =
    '#' + SHEET_ID + '{display:none}' +
    '.pp-page{position:relative;width:8.5in;height:11in;overflow:hidden;page-break-after:always;break-after:page;background:#fff;color:#000}' +
    '.pp-item{position:absolute;white-space:nowrap;overflow:hidden;font-family:"Courier New",Courier,monospace;line-height:1;box-sizing:border-box}' +
    '.pp-line{border-bottom:1px solid #000}' +
    '.pp-outline{border:1px dashed #666;color:#444}' +
    '.pp-watermark{position:absolute;left:0;top:4.5in;width:8.5in;text-align:center;font:bold 40pt sans-serif;color:#bbb;transform:rotate(-30deg)}' +
    '.pp-page:last-child{page-break-after:auto;break-after:auto}' +
    // the page's own body padding (artifact.css) would push every box off the stock and spill each page
    '@media print{html,body{margin:0 !important;padding:0 !important;background:#fff !important}' +
      'body>*{display:none !important}body>#' + SHEET_ID + '{display:block !important}}' +
    '@page{size:letter;margin:0}';

  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }

  // Pure: the inline style of one item, in inches and points. Exported for tests.
  function inchesStyle(item) {
    item = item || {};
    return {
      position: 'absolute',
      left: num(item.x_in) + 'in',
      top: num(item.y_in) + 'in',
      width: num(item.w_in) + 'in',
      height: num(item.h_in) + 'in',
      fontSize: num(item.font_pt) + 'pt',
      textAlign: item.align === 'right' ? 'right' : 'left',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
    };
  }

  function ensureStyle(doc) {
    if (doc.getElementById(STYLE_ID)) return;
    var st = doc.createElement('style');
    st.id = STYLE_ID;
    st.textContent = PRINT_CSS;
    (doc.head || doc.body).appendChild(st);
  }

  function clearSheet(doc) {
    var old = doc && doc.getElementById(SHEET_ID);
    if (old) {
      old.textContent = '';
      old.remove();
    }
  }

  function buildSheet(pages, doc) {
    clearSheet(doc);
    ensureStyle(doc);
    var sheet = doc.createElement('div');
    sheet.id = SHEET_ID;
    var list = Array.isArray(pages) ? pages : [];
    list.forEach(function (pg, i) {
      var page = doc.createElement('div');
      page.className = 'pp-page';
      var spec = (pg && pg.page) || {};
      page.style.width = (num(spec.width_in) || 8.5) + 'in';
      page.style.height = (num(spec.height_in) || 11) + 'in';
      page.style.position = 'relative';
      // a break after the last page would feed one blank sheet of stock
      page.style.pageBreakAfter = i < list.length - 1 ? 'always' : 'auto';
      if (pg && pg.check_id) page.setAttribute('data-check', String(pg.check_id));
      if (pg && pg.watermark) {
        var wm = doc.createElement('div');
        wm.className = 'pp-watermark';
        wm.textContent = String(pg.watermark);
        page.appendChild(wm);
      }
      ((pg && pg.items) || []).forEach(function (item) {
        var span = doc.createElement('span');
        span.className = 'pp-item' + (item.line ? ' pp-line' : '') + (item.outline ? ' pp-outline' : '');
        var s = inchesStyle(item);
        Object.keys(s).forEach(function (k) { span.style[k] = s[k]; });
        if (item.line) span.style.borderBottom = '1px solid #000';
        if (item.outline) span.style.border = '1px dashed #666';
        span.setAttribute('data-key', String(item.key || ''));
        span.textContent = item.text == null ? '' : String(item.text);
        page.appendChild(span);
      });
      sheet.appendChild(page);
    });
    doc.body.appendChild(sheet);
    return sheet;
  }

  return { SHEET_ID: SHEET_ID, FONT_CHAR_EM: FONT_CHAR_EM, inchesStyle: inchesStyle, buildSheet: buildSheet, clearSheet: clearSheet, PRINT_CSS: PRINT_CSS };
});
