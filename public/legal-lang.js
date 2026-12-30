(function () {
  var VALID = { en: true, ja: true, 'zh-tw': true, ko: true };
  var NAV_LABELS = {
    en: { privacy: 'Privacy', terms: 'Terms', support: 'Support', deleteAccount: 'Delete Account', back: 'Back to App' },
    ja: { privacy: 'プライバシー', terms: '利用規約', support: 'サポート', deleteAccount: 'アカウント削除', back: 'アプリに戻る' },
    'zh-tw': { privacy: '隱私權', terms: '使用條款', support: '支援', deleteAccount: '刪除帳號', back: '返回應用程式' },
    ko: { privacy: '개인정보처리방침', terms: '이용약관', support: '지원', deleteAccount: '계정 삭제', back: '앱으로 돌아가기' },
  };

  function norm(v) {
    var s = String(v || '').replace(/^#/, '').trim().toLowerCase();
    if (s === 'zh' || s === 'zh-hant' || s === 'zh_tw') return 'zh-tw';
    return VALID[s] ? s : '';
  }

  function detectInitialLang() {
    var fromHash = norm(window.location.hash);
    if (fromHash) return fromHash;
    try {
      var saved = norm(window.localStorage.getItem('pr_lang'));
      if (saved) return saved;
    } catch (_) {
      // ignore
    }
    return 'en';
  }

  function applyLang(lang, updateHash) {
    var active = VALID[lang] ? lang : 'en';
    document.documentElement.lang = active;

    var container = document.getElementById('legal-sections');
    var targetSec = document.getElementById(active);
    if (container && targetSec && targetSec.parentNode === container) {
      container.insertBefore(targetSec, container.firstChild);
    }

    var pills = document.querySelectorAll('.lang-jump a[data-legal-lang]');
    for (var i = 0; i < pills.length; i++) {
      var a = pills[i];
      var isCur = a.getAttribute('data-legal-lang') === active;
      a.classList.toggle('is-active', isCur);
      a.setAttribute('aria-current', isCur ? 'true' : 'false');
    }

    var lbl = NAV_LABELS[active] || NAV_LABELS.en;
    var navLinks = document.querySelectorAll('header nav a[data-nav-doc]');
    for (var j = 0; j < navLinks.length; j++) {
      var na = navLinks[j];
      var key = na.getAttribute('data-nav-doc');
      var base = na.getAttribute('data-base-href') || na.getAttribute('href').split('#')[0];
      na.setAttribute('href', base + '#' + active);
      if (key && lbl[key]) na.textContent = lbl[key];
    }

    var crossLinks = document.querySelectorAll('a[data-cross-doc]');
    for (var k = 0; k < crossLinks.length; k++) {
      var ca = crossLinks[k];
      var cbase = ca.getAttribute('data-base-href') || ca.getAttribute('href').split('#')[0];
      ca.setAttribute('href', cbase + '#' + active);
    }

    var backEl = document.getElementById('legal-back-app');
    if (backEl) backEl.textContent = lbl.back;

    if (updateHash && window.location.hash !== '#' + active) {
      try {
        window.history.replaceState(null, '', '#' + active);
      } catch (_) {
        // ignore
      }
    }
  }

  function init() {
    var pills = document.querySelectorAll('.lang-jump a[data-legal-lang]');
    for (var i = 0; i < pills.length; i++) {
      pills[i].addEventListener('click', function (ev) {
        var lang = norm(this.getAttribute('data-legal-lang'));
        if (!lang) return;
        ev.preventDefault();
        applyLang(lang, true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }

    window.addEventListener('hashchange', function () {
      var h = norm(window.location.hash);
      if (h) applyLang(h, false);
    });

    applyLang(detectInitialLang(), false);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
