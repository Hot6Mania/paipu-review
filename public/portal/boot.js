(function () {
  try {
    var saved = localStorage.getItem('pr_theme');
    var pref = (saved === 'light' || saved === 'dark' || saved === 'system') ? saved : 'system';
    var theme = pref === 'system'
      ? (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : pref;
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.themePref = pref;
    var savedLang = localStorage.getItem('pr_lang');
    if (savedLang === 'ko' || savedLang === 'ja' || savedLang === 'en' || savedLang === 'zh-tw') {
      document.documentElement.lang = savedLang;
    }
    if (localStorage.getItem('pr_lang_locked') === '1') {
      document.documentElement.dataset.langLocked = '1';
    }
    if (localStorage.getItem('pr_zoom_locked') === '1') {
      document.documentElement.dataset.zoomLocked = '1';
    }
  } catch (_) {}
})();
(function () {
  window.addEventListener('error', function (ev) {
    var t = ev && ev.target;
    if (t && t.tagName === 'SCRIPT' && /\/assets\/index-/.test(t.src || '')) {
      try {
        var k = 'pr_stale_reload_ts';
        var prev = Number(sessionStorage.getItem(k) || '0');
        if (Date.now() - prev > 15000) {
          sessionStorage.setItem(k, String(Date.now()));
          location.reload();
        }
      } catch (_) {}
    }
  }, true);
})();
