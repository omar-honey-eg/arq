/* روابط قانونية جوه شاشة الإعدادات — ضيف السطر ده قبل </body> في index.html:
   <script src="legal-links.js"></script>  */
(function () {
  var LEGAL = '<div class="card" id="legalCard"><h2 class="sec">قانوني<span class="ln"></span></h2>'
    + '<p class="small" style="line-height:2.2">'
    + '<a href="privacy.html">سياسة الخصوصية</a> &middot; '
    + '<a href="terms.html">شروط الاستخدام</a> &middot; '
    + '<a href="about.html">من نحن</a> &middot; '
    + '<a href="contact.html">اتصل بنا</a></p></div>';
  function hook() {
    if (typeof window.openSheet !== 'function') return false;
    var orig = window.openSheet;
    window.openSheet = function (title, html) {
      try {
        if (String(title || '').indexOf('الإعدادات') > -1 && String(html || '').indexOf('legalCard') === -1) {
          html = String(html || '') + LEGAL;
          return orig.call(this, title, html);
        }
      } catch (e) {}
      return orig.apply(this, arguments);
    };
    return true;
  }
  if (!hook()) document.addEventListener('DOMContentLoaded', hook);
})();
