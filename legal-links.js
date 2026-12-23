/* روابط قانونية جوه شاشة الإعدادات.
   ضيف السطر ده قبل </body> في index.html:
   <script src="legal-links.js"></script>
   بيشتغل على DOM مباشرة، مش محتاج أي دالة من البرنامج. */
(function () {
  var ID = 'legalCard';
  var LINKS = '<div style="font-weight:700;font-size:14px;margin-bottom:6px">قانوني</div>'
    + '<a href="privacy.html" style="margin-inline-end:14px">سياسة الخصوصية</a>'
    + '<a href="terms.html" style="margin-inline-end:14px">شروط الاستخدام</a>'
    + '<a href="about.html" style="margin-inline-end:14px">من نحن</a>'
    + '<a href="contact.html">اتصل بنا</a>'
    + '<div style="margin-top:8px"><a href="landing.html" style="font-weight:700">أدوات الصيدلي — أجزخانة ودواپيديا</a></div>';

  function inject() {
    if (document.getElementById(ID)) return;
    var nodes = document.querySelectorAll('div,section,article');
    var target = null;
    for (var i = 0; i < nodes.length; i++) {
      var t = nodes[i].textContent || '';
      if (t.indexOf('الدعم الفني') > -1 && t.length < 300) { target = nodes[i]; break; }
    }
    if (!target) return;
    var d = document.createElement('div');
    d.id = ID;
    d.className = target.className || 'card';
    d.setAttribute('style', 'margin-top:12px;padding:14px 16px;font-size:13px;line-height:2.2');
    d.innerHTML = LINKS;
    if (target.parentNode) target.parentNode.insertBefore(d, target.nextSibling);
  }

  try {
    new MutationObserver(inject).observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) {}
  document.addEventListener('DOMContentLoaded', inject);
  window.addEventListener('load', inject);
  setTimeout(inject, 1200);
})();
